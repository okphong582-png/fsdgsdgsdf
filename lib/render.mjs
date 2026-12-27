// Biến luồng sự kiện của agent thành tin nhắn Telegram:
//  - một tin "hoạt động" cập nhật trực tiếp: đang suy nghĩ, đang chạy code, câu trả lời đang hình thành;
//  - khi xong: gọn lại thành suy nghĩ + code (thu gọn) rồi câu trả lời, và gửi các file đã tạo.
import { promises as fs } from 'node:fs';
import { getRun } from './agent.mjs';
import { resolveIn } from './sandbox.mjs';
import { esc, chunk } from './telegram.mjs';

const IMG = /\.(png|jpe?g|webp|gif)$/i;
const EDIT_MS = Number(process.env.MIZZE_EDIT_MS) || 1800;
const tail = (s, n) => (s.length > n ? `…${s.slice(-n)}` : s);
const expand = (title, body, n = 1200) => `${title}\n<blockquote expandable>${esc(tail(body.trim(), n))}</blockquote>`;

export async function renderTurn(tg, tgChat, chat, { showThinking = true } = {}) {
  const run = getRun(chat.id);
  if (!run) return;

  const st = {
    status: '💭 Đang suy nghĩ…', think: '', answer: '',
    acts: [], byId: new Map(), files: new Map(),
    model: null, inTok: 0, outTok: 0, cost: 0,
    msgId: null, lastText: '', lastPaint: 0, timer: null, note: null, errored: false, paused: null, stopped: false,
  };
  await tg.action(tgChat, 'typing');
  try { st.msgId = (await tg.send(tgChat, '💭 Đang suy nghĩ…')).message_id; } catch { /* vẫn chạy tiếp */ }

  const buildLive = () => {
    const parts = [`<b>${esc(st.status)}</b>`];
    if (showThinking && st.think.trim()) parts.push(expand('💭 Suy nghĩ', st.think, 700));
    const a = st.acts.at(-1);
    if (a && (a.out || a.code)) {
      if (a.code) parts.push(`🧩 <code>${esc(a.lang || 'code')}</code>`);
      if (a.out) parts.push(`<blockquote expandable>${esc(tail(a.out, 600))}</blockquote>`);
    }
    if (st.answer.trim()) parts.push(esc(tail(st.answer, 2500)));
    let text = parts.join('\n');
    if (text.length > 4000) text = text.slice(0, 4000);
    return text || '…';
  };

  const paint = async (force) => {
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    const gap = Date.now() - st.lastPaint;
    if (!force && gap < EDIT_MS) { st.timer = setTimeout(() => paint(false), EDIT_MS - gap); return; }
    const text = buildLive();
    if (text === st.lastText) return;
    st.lastText = text; st.lastPaint = Date.now();
    if (!st.msgId) { try { st.msgId = (await tg.send(tgChat, text)).message_id; } catch {} }
    else await tg.edit(tgChat, st.msgId, text).catch(() => {});
  };

  const handle = (e) => {
    switch (e.t) {
      case 'think': st.think += e.d; st.status = '💭 Đang suy nghĩ…'; return paint();
      case 'text': st.answer += e.d; st.status = '✍️ Đang trả lời…'; return paint();
      case 'model': st.model = e.d; return;
      case 'note': if (e.d !== st.note) { st.note = e.d; tg.send(tgChat, `ℹ️ <i>${esc(e.d)}</i>`).catch(() => {}); } return;
      case 'retry': st.status = e.busy ? '⏳ Model đang bận, thử lại…' : '⏳ Đang thử lại…'; return paint();
      case 'prep': st.status = toolStatus(e.name, e.path); return paint();
      case 'tool': {
        const a = { id: e.id, name: e.name, out: '', code: '', lang: '', result: null };
        if (e.name === 'run_code') { try { const g = JSON.parse(e.args || '{}'); a.code = g.code || ''; a.lang = g.language || (g.file || '').split('.').pop(); a.file = g.file; } catch {} }
        st.acts.push(a); st.byId.set(e.id, a);
        st.status = toolStatus(e.name, a.file);
        return paint();
      }
      case 'out': { const a = st.byId.get(e.id); if (a) a.out += e.d; st.status = '🏃 Đang chạy…'; return paint(); }
      case 'result': { const a = st.byId.get(e.id); if (a) { a.result = e.text; a.ok = e.ok; } return; }
      case 'files': if (e.path && !e.path.startsWith('.run/')) st.files.set(e.path, true); return;
      case 'usage': st.inTok += e.in || 0; st.outTok += e.out || 0; st.cost = e.sum || st.cost; return;
      case 'paused': st.paused = e.d; return;
      case 'error': st.errored = true; tg.send(tgChat, `⚠️ ${esc(e.d)}`).catch(() => {}); return;
      case 'stopped': st.stopped = true; return;
      default: return;
    }
  };

  // Chạy qua các sự kiện (kể cả đã phát trước khi ta kịp đăng ký).
  await new Promise((resolve) => {
    let i = 0;
    const flush = () => {
      while (i < run.events.length) {
        const e = run.events[i++];
        if (e.t === 'done') { run.listeners.delete(flush); resolve(); return; }
        try { handle(e); } catch (err) { console.error('render:', err); }
      }
    };
    run.listeners.add(flush);
    flush();
  });

  await finish(tg, tgChat, chat, st, showThinking);
}

function toolStatus(name, path) {
  const where = path ? ` ${path}` : '';
  switch (name) {
    case 'run_code': return '🏃 Đang chạy code…';
    case 'write_file': return `✍️ Đang ghi${where}…`;
    case 'edit_file': return `✍️ Đang sửa${where}…`;
    case 'read_file': return `📖 Đang đọc${where}…`;
    case 'search_files': return '🔎 Đang tìm trong file…';
    case 'list_files': return '📂 Đang xem file…';
    case 'delete_file': return `🗑️ Đang xoá${where}…`;
    case 'process_large_file': return '📚 Đang xử lý file lớn…';
    default: return '🛠️ Đang làm…';
  }
}

async function finish(tg, tgChat, chat, st, showThinking) {
  if (st.timer) clearTimeout(st.timer);

  // Các khối hiển thị: suy nghĩ (thu gọn), code + kết quả chạy (thu gọn), rồi câu trả lời.
  const blocks = [];
  if (showThinking && st.think.trim()) blocks.push(expand('💭 <b>Suy nghĩ của AI</b> <i>(chạm để mở)</i>', st.think, 1500));
  for (const a of st.acts) {
    if (a.name !== 'run_code' && a.name !== 'process_large_file') continue;
    const bits = [];
    if (a.code) bits.push(`${a.ok === false ? '❌' : '🧩'} <b>Chạy ${esc(a.lang || 'code')}</b>\n<blockquote expandable>${esc(tail(a.code, 1500))}</blockquote>`);
    if (a.result) bits.push(`<blockquote expandable>${esc(tail(a.result, 1500))}</blockquote>`);
    if (bits.length) blocks.push(bits.join('\n'));
  }

  const answer = st.answer.trim();
  if (st.paused) blocks.push(`⏸️ <i>${esc(st.paused)}</i>`);
  if (st.stopped && !answer) blocks.push('⏹️ Đã dừng.');
  if (answer) for (const c of chunk(answer)) blocks.push(esc(c));
  if (!blocks.length) blocks.push(st.errored ? '⚠️ Có lỗi, chưa trả lời được.' : '✅ Xong.');

  // Khối đầu thay vào tin hoạt động; các khối sau gửi tiếp.
  const [first, ...rest] = blocks;
  if (st.msgId) await tg.edit(tgChat, st.msgId, first).catch(() => tg.send(tgChat, first));
  else await tg.send(tgChat, first);
  for (const b of rest) await tg.send(tgChat, b);

  // Gửi các file đã tạo trong lượt này.
  let sent = 0;
  for (const p of st.files.keys()) {
    if (sent >= 20) { await tg.send(tgChat, `📎 …còn nhiều file nữa trong thư mục làm việc.`).catch(() => {}); break; }
    try {
      const abs = resolveIn(chat.id, p);
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat?.isFile() || stat.size === 0 || stat.size > 48_000_000) continue;
      const buf = await fs.readFile(abs);
      const name = p.split('/').pop();
      await tg.sendFile(tgChat, buf, name, { photo: IMG.test(p), caption: `📎 ${esc(p)}` });
      sent++;
    } catch (e) { /* bỏ qua file gửi lỗi */ }
  }
}
