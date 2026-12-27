// Mizze — bot Telegram chat với AI. Chạy bằng long-polling, không cần URL công khai.
//   node bot.mjs
// Cần biến môi trường TELEGRAM_BOT_TOKEN (để trong .env hoặc GitHub Secrets).
import { promises as fs } from 'node:fs';
import http from 'node:http';
import { Telegram, esc } from './lib/telegram.mjs';
import { Dispatcher } from './lib/dispatch.mjs';
import { renderTurn } from './lib/render.mjs';
import * as agent from './lib/agent.mjs';
import * as map from './lib/map.mjs';
import { resolveIn } from './lib/sandbox.mjs';
import { models } from './lib/openrouter.mjs';

try { process.loadEnvFile(); } catch { /* không có .env cũng được */ }

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) { console.error('Thiếu TELEGRAM_BOT_TOKEN. Đặt trong .env hoặc GitHub Secrets.'); process.exit(1); }

const OPTS = {
  model: process.env.MIZZE_MODEL || 'kilo:particle-ai/particle-1:free',
  effort: process.env.MIZZE_EFFORT || 'low',
  fast: process.env.MIZZE_FAST !== '0',
  fallback: process.env.MIZZE_FALLBACK !== '0',
  save: process.env.MIZZE_SAVE === '1',
};
const CONCURRENCY = Number(process.env.MIZZE_CONCURRENCY) || 10;
const ALLOW = (process.env.MIZZE_ALLOW || '').split(/[,\s]+/).filter(Boolean);
const allowed = (userId) => !ALLOW.length || ALLOW.includes(String(userId));

const tg = new Telegram(TOKEN);
const dispatcher = new Dispatcher({ concurrency: CONCURRENCY, handle: handleJob });

async function handleJob(_key, { tgChat, text, files }) {
  const chat = await map.getChat(tgChat);
  const { think } = map.getSettings(tgChat);
  try {
    await agent.send(chat, { text, files, opts: { ...OPTS } });
    await renderTurn(tg, tgChat, chat, { showThinking: think });
  } catch (e) {
    console.error('handleJob:', e);
    await tg.send(tgChat, `⚠️ ${esc(e.message || 'Có lỗi, thử lại nhé.')}`).catch(() => {});
  }
}

// ── Nhận và phân loại tin nhắn ────────────────────────────────────────────────
async function onMessage(m) {
  const tgChat = m.chat.id;
  if (!allowed(m.from?.id)) { await tg.send(tgChat, '🚫 Bot này đang giới hạn người dùng.').catch(() => {}); return; }

  const text = (m.text || m.caption || '').trim();
  if (text.startsWith('/')) { if (await onCommand(tgChat, text)) return; }

  const files = [];
  const file = m.document || (m.photo && m.photo[m.photo.length - 1]) || m.video || m.audio || m.voice;
  if (file) {
    const saved = await saveIncoming(tgChat, m, file);
    if (saved === null) { await tg.send(tgChat, '⚠️ File lớn quá (bot chỉ tải được file ≤ 20MB từ Telegram).').catch(() => {}); return; }
    if (saved) files.push(saved);
  }

  const prompt = text.startsWith('/') ? text.replace(/^\/\w+\s*/, '') : text;
  if (!files.length && !prompt) return;
  const body = prompt || 'Đọc file mình vừa gửi, phân tích rồi tóm tắt giúp.';

  console.log(`[tin] chat ${tgChat}${files.length ? ' +file' : ''}: ${body.slice(0, 50).replace(/\n/g, ' ')}`);
  const { position } = dispatcher.submit(tgChat, { tgChat, text: body, files });
  if (position >= CONCURRENCY) await tg.send(tgChat, `⏳ Đang đông, tới lượt mình trả lời ngay (khoảng vị trí ${position}).`).catch(() => {});
}

async function onCommand(tgChat, text) {
  const [cmd, arg] = text.slice(1).split(/\s+/, 2);
  switch (cmd.toLowerCase().replace(/@.*$/, '')) {
    case 'start':
      await tg.send(tgChat, '👋 Chào bạn! Mình là <b>Mizze</b>.\nNhắn gì cũng được: hỏi đáp, viết web, viết script, xử lý dữ liệu, hay gửi file để mình phân tích.\n\n/new — bắt đầu cuộc mới\n/stop — dừng việc đang chạy\n/think on|off — bật/tắt hiện suy nghĩ\n/help — trợ giúp');
      return true;
    case 'help':
      await tg.send(tgChat, 'Cứ nhắn yêu cầu bằng tiếng Việt. Mình có thể viết & chạy code (Python/JS) trong sandbox, nhận và gửi file.\nLệnh: /new, /stop, /think on|off');
      return true;
    case 'new': {
      agent.stop((await map.getChat(tgChat)).id);
      await map.newChat(tgChat);
      await tg.send(tgChat, '🆕 Đã mở cuộc chat mới, quên hết nội dung cũ.');
      return true;
    }
    case 'stop': {
      const chat = await map.getChat(tgChat);
      agent.stop(chat.id);
      await tg.send(tgChat, '⏹️ Đã yêu cầu dừng.');
      return true;
    }
    case 'think': {
      const on = /^(on|bật|1|true)/i.test(arg || '');
      await map.setThinking(tgChat, on);
      await tg.send(tgChat, on ? '💭 Sẽ hiện suy nghĩ của AI.' : '🙈 Sẽ ẩn suy nghĩ của AI.');
      return true;
    }
    default:
      return false; // lệnh lạ: coi phần còn lại như lời nhắn
  }
}

async function saveIncoming(tgChat, m, file) {
  try {
    if (file.file_size && file.file_size > 20_000_000) return null;
    const info = await tg.getFileInfo(file.file_id);
    if (!info.file_path) return null;
    const buf = await tg.download(info.file_path);
    const chat = await map.getChat(tgChat);
    let name = file.file_name || `${m.photo ? 'anh' : m.voice ? 'voice' : 'file'}-${Date.now().toString(36)}.${(info.file_path.split('.').pop() || 'bin')}`;
    name = name.replace(/[\\/]/g, '_').replace(/[\0:*?"<>|]/g, '').slice(0, 120) || 'file.bin';
    const abs = resolveIn(chat.id, name);
    await fs.writeFile(abs, buf);
    return name;
  } catch (e) { console.error('saveIncoming:', e); return ''; }
}

// ── Vòng long-polling ─────────────────────────────────────────────────────────
export { onMessage, onCommand, dispatcher, tg };
let running = true;
async function poll() {
  let offset;
  // Bỏ qua các update tồn đọng từ lần chạy trước.
  try { const old = await tg.getUpdates(undefined, 0); if (old.length) offset = old.at(-1).update_id + 1; } catch {}
  while (running) {
    let updates;
    try { updates = await tg.getUpdates(offset, 30); }
    catch (e) { console.error('getUpdates:', e.message); await new Promise((r) => setTimeout(r, 3000)); continue; }
    for (const u of updates) {
      offset = u.update_id + 1;
      if (u.message) onMessage(u.message).catch((e) => console.error('onMessage:', e));
    }
  }
}

async function main() {
  // Máy chủ HTTP nhỏ (để nền tảng như Render kiểm tra "còn sống"; không bắt buộc).
  if (process.env.PORT) {
    http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('Mizze ok\n'); })
      .listen(Number(process.env.PORT), () => console.log(`HTTP health trên cổng ${process.env.PORT}`));
  }
  process.on('SIGINT', () => { running = false; process.exit(0); });
  process.on('SIGTERM', () => { running = false; process.exit(0); });

  const me = await tg.me();
  console.log(`Mizze đang chạy: @${me.username} · tối đa ${CONCURRENCY} lượt cùng lúc · model ${OPTS.model}`);
  models().then((list) => console.log(`Đã nạp ${list.length} model (${new Set(list.map((m) => m.source)).size} nguồn).`)).catch((e) => console.error('Nạp model:', e.message));
  await tg.setCommands([
    { command: 'new', description: 'Bắt đầu cuộc chat mới' },
    { command: 'stop', description: 'Dừng việc đang chạy' },
    { command: 'think', description: 'Bật/tắt hiện suy nghĩ (on/off)' },
    { command: 'help', description: 'Trợ giúp' },
  ]);
  await poll();
}

// Chỉ tự chạy khi gọi trực tiếp `node bot.mjs`, không chạy khi được test nhập vào.
if (process.env.MIZZE_IMPORT !== '1') main();
