// Thư mục làm việc riêng cho từng cuộc chat, và chạy code cô lập trong đó.
import { spawn } from 'node:child_process';
import { promises as fs, mkdirSync, realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.AI_CHAT_DATA ? path.resolve(process.env.AI_CHAT_DATA) : ROOT;
export const WORKSPACES = path.join(DATA, 'workspaces');
export const CHATS = path.join(DATA, 'data', 'chats');
mkdirSync(WORKSPACES, { recursive: true });
mkdirSync(CHATS, { recursive: true });

const RUNNER = path.join(ROOT, 'runner');
const PYODIDE = path.join(ROOT, 'node_modules', 'pyodide');
const MAX_OUT = 400_000;
const TMP = '.run';

export const validId = (id) => /^[a-z0-9]{16,40}$/.test(id || '');
export function workspace(id) {
  if (!validId(id)) throw new Error('Mã cuộc chat không hợp lệ');
  const dir = path.join(WORKSPACES, id);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Đổi đường dẫn AI/người dùng đưa thành đường dẫn thật, không bao giờ ra ngoài thư mục làm việc. */
export function resolveIn(id, p) {
  const ws = workspace(id);
  let rel = String(p ?? '').replace(/\\/g, '/').replace(/^\/?workspace(\/|$)/, '').replace(/^(\.?\/)+/, '');
  if (/[\0:*?"<>|]/.test(rel)) throw new Error(`Đường dẫn có ký tự không dùng được: ${p}`);
  if (rel.split('/').some((s) => /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) || (/[. ]$/.test(s) && s !== '.' && s !== '..'))) throw new Error(`Tên file không hợp lệ: ${p}`);
  const abs = path.resolve(ws, rel);
  if (abs !== ws && !abs.startsWith(ws + path.sep)) throw new Error(`Đường dẫn ra ngoài sandbox: ${p}`);
  // Phòng khi có liên kết (symlink/junction) trỏ ra ngoài.
  let probe = abs;
  for (;;) {
    try {
      const real = realpathSync(probe);
      const realWs = realpathSync(ws);
      if (real !== realWs && !real.startsWith(realWs + path.sep)) throw new Error(`Đường dẫn ra ngoài sandbox: ${p}`);
      break;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      probe = path.dirname(probe);
    }
  }
  return abs;
}
const relOf = (id, abs) => path.relative(workspace(id), abs).split(path.sep).join('/');

export async function listFiles(id, limit = 3000) {
  const ws = workspace(id);
  const out = [];
  const walk = async (dir) => {
    for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit) return;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (!(dir === ws && e.name === TMP)) await walk(abs); }
      else if (e.isFile()) {
        const st = await fs.stat(abs).catch(() => null);
        if (st) out.push({ path: relOf(id, abs), size: st.size, mtime: Math.round(st.mtimeMs) });
      }
    }
  };
  await walk(ws);
  return out;
}

export async function isBinary(abs) {
  const h = await fs.open(abs, 'r');
  try {
    const { bytesRead, buffer } = await h.read(Buffer.alloc(8192), 0, 8192, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally { await h.close(); }
}
export async function readText(id, p) {
  const abs = resolveIn(id, p);
  const st = await fs.stat(abs).catch(() => null);
  if (!st?.isFile()) throw new Error(`Không có file: ${p}`);
  if (await isBinary(abs)) throw new Error(`File nhị phân, không đọc dạng chữ được: ${p} (${st.size} byte)`);
  return fs.readFile(abs, 'utf8');
}
export async function writeText(id, p, content) {
  const abs = resolveIn(id, p);
  if (abs === workspace(id)) throw new Error('Thiếu tên file');
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return relOf(id, abs);
}
export async function removePath(id, p) {
  const abs = resolveIn(id, p);
  if (abs === workspace(id)) throw new Error('Không xoá cả thư mục làm việc');
  await fs.rm(abs, { recursive: true });
}

// ── Chạy code ────────────────────────────────────────────────────────────────
const slots = Math.max(2, Math.floor(cpus().length / 2));
let active = 0;
const waiting = [];
const acquire = () => (active < slots ? (active++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
const release = () => { const n = waiting.shift(); if (n) n(); else active--; };

export async function runCode({ id, language, code, file, args = [], timeout = 60, onOut, signal }) {
  const ws = workspace(id);
  let rel = file ? relOf(id, resolveIn(id, file)) : null;
  let tmp = null;
  const lang = language || (/\.py$/i.test(rel || '') ? 'python' : 'javascript');
  if (!rel) {
    if (!code) throw new Error('Cần "code" hoặc "file"');
    const ext = lang === 'python' ? 'py' : /^\s*(import\s[\s\S]*?from\s|import\s*['"{*]|export\s)|^\s*(const|let|var)?.*\bawait\s/m.test(code) && !/\brequire\s*\(/.test(code) ? 'mjs' : 'cjs';
    rel = `${TMP}/${randomBytes(5).toString('hex')}.${ext}`;
    tmp = path.join(ws, rel);
    await fs.mkdir(path.dirname(tmp), { recursive: true });
    await fs.writeFile(tmp, code);
  } else await fs.access(path.join(ws, rel)).catch(() => { throw new Error(`Không có file: ${file}`); });

  const secs = Math.min(Math.max(Number(timeout) || 60, 1), 300);
  const list = args.map(String);
  await acquire();
  try {
    if (signal?.aborted) return { ok: false, exit: null, why: 'Đã dừng', output: '', ms: 0 };
    const p = lang === 'python' ? takePython(id) : launch(ws, [path.join(ws, rel), ...list]);
    const t0 = Date.now();
    return await new Promise((resolve) => {
      let output = '', why = null;
      const stop = (r) => { why ||= r; p.kill('SIGKILL'); };
      const timer = setTimeout(() => stop(`Quá ${secs} giây, đã dừng`), secs * 1000);
      const abort = () => stop('Đã dừng');
      signal?.addEventListener('abort', abort);
      const add = () => {
        const dec = new TextDecoder();
        return (b) => {
          const s = dec.decode(b, { stream: true });
          if (output.length < MAX_OUT) { output += s; onOut?.(s); } else stop('In ra quá nhiều, đã dừng');
        };
      };
      p.stdout.on('data', add());
      p.stderr.on('data', add());
      p.on('error', (e) => { why = e.message; });
      p.on('close', (exit) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        const clean = output.replaceAll(ws + path.sep, '').replaceAll(ws, '/workspace').replaceAll(RUNNER, 'sandbox');
        resolve({ ok: exit === 0 && !why, exit, why, output: clean, ms: Date.now() - t0 });
      });
      p.stdin.on('error', () => {});
      p.stdin.end(lang === 'python' ? JSON.stringify({ script: rel, args: list }) : '');
    });
  } finally {
    release();
    if (tmp) await fs.rm(tmp, { force: true }).catch(() => {});
    if (lang === 'python') warmPython(id);
  }
}

function launch(ws, rest, python = false) {
  const read = python ? [ws, RUNNER, PYODIDE] : [ws, RUNNER];
  const argv = ['--permission', ...read.map((r) => `--allow-fs-read=${r}`), `--allow-fs-write=${ws}`,
    '--max-old-space-size=768', '--no-warnings', '--require', path.join(RUNNER, 'guard.cjs')];
  if (python) argv.push('--wasm-lazy-compilation');
  // Môi trường gần như trống: API key và biến của máy không lọt vào đây.
  const env = { SystemRoot: process.env.SystemRoot || '', TEMP: ws, TMP: ws, HOME: ws, NO_COLOR: '1' };
  if (python) env.SANDBOX_PY = '1';
  return spawn(process.execPath, [...argv, ...rest], { cwd: ws, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
}

// Giữ sẵn tối đa một tiến trình Python đã nạp xong, cho cuộc chat dùng Python gần nhất.
let warm = null;
export function dropWarm(id) {
  if (!warm || (id && warm.id !== id)) return;
  clearTimeout(warm.timer);
  warm.p.kill('SIGKILL');
  warm = null;
}
export function warmPython(id) {
  if (process.env.AI_CHAT_NO_WARM || warm?.id === id) return;
  dropWarm();
  const p = launch(workspace(id), [path.join(RUNNER, 'python.mjs'), workspace(id)], true);
  const mine = { id, p, timer: setTimeout(() => dropWarm(id), 5 * 60_000) };
  mine.timer.unref();
  p.on('error', () => {});
  p.on('exit', () => { if (warm === mine) { clearTimeout(mine.timer); warm = null; } });
  warm = mine;
}
function takePython(id) {
  if (warm?.id === id && warm.p.exitCode === null) {
    const { p, timer } = warm;
    clearTimeout(timer);
    warm = null;
    return p;
  }
  return launch(workspace(id), [path.join(RUNNER, 'python.mjs'), workspace(id)], true);
}
process.on('exit', () => dropWarm());
