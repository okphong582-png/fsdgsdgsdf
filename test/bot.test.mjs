// Kiểm tra lắp ghép bot: nhận tin/lệnh/file → điều phối → trả lời, qua Telegram giả + model giả.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startModel, startTelegram } from './helpers.mjs';

let bot, m, tgs;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 10_000) {
  const t0 = Date.now();
  for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await sleep(30); }
}

before(async () => {
  m = startModel(); tgs = startTelegram();
  const mUrl = await m.url; const tUrl = await tgs.url;
  const DATA = mkdtempSync(path.join(tmpdir(), 'mizzebot-'));
  Object.assign(process.env, {
    MIZZE_IMPORT: '1', TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_BASE: tUrl,
    OPENROUTER_BASE: mUrl, KILO_BASE: `${mUrl}/kilo`, OVH_BASE: `${mUrl}/ovh`, OPENROUTER_API_KEY: 'k',
    AI_CHAT_NO_WARM: '1', AI_CHAT_DATA: DATA, MIZZE_MODEL: 'big', MIZZE_EDIT_MS: '10',
  });
  bot = await import('../bot.mjs');
});
after(() => { m.close(); tgs.close(); });

test('nhắn chữ: trả lời rồi gửi về Telegram', async () => {
  m.script = () => ({ text: 'Xin chào bạn nhé' });
  await bot.onMessage({ chat: { id: 555 }, from: { id: 1 }, text: 'hello' });
  await waitFor(() => tgs.text().includes('Xin chào bạn nhé'));
});

test('lệnh /start và /help', async () => {
  tgs.sends.length = 0;
  await bot.onMessage({ chat: { id: 1 }, from: { id: 1 }, text: '/start' });
  assert.match(tgs.text(), /Mizze/);
  await bot.onMessage({ chat: { id: 1 }, from: { id: 1 }, text: '/help' });
  assert.match(tgs.text(), /sandbox/);
});

test('nhận file, lưu vào sandbox, cho AI đọc rồi trả lời', async () => {
  tgs.files['docs/FID'] = Buffer.from('NOIDUNG_FILE');
  m.seen = []; m.script = () => ({ text: 'Đã đọc xong file' });
  await bot.onMessage({ chat: { id: 777 }, from: { id: 1 }, document: { file_id: 'FID', file_name: 'data.txt', file_size: 12 }, caption: 'phân tích giúp' });
  await waitFor(() => tgs.text().includes('Đã đọc xong file'));
  assert.ok(m.seen.some((b) => JSON.stringify(b.messages).includes('NOIDUNG_FILE')), 'model đã thấy nội dung file');
});

test('/think off thì ẩn suy nghĩ', async () => {
  await bot.onMessage({ chat: { id: 888 }, from: { id: 1 }, text: '/think off' });
  tgs.sends.length = 0;
  m.script = () => ({ think: 'nghĩ bí mật', text: 'Câu trả lời' });
  await bot.onMessage({ chat: { id: 888 }, from: { id: 1 }, text: 'làm gì đó' });
  await waitFor(() => tgs.text().includes('Câu trả lời'));
  assert.ok(!tgs.text().includes('nghĩ bí mật') && !tgs.text().includes('Suy nghĩ'));
});

test('danh sách model gồm nhiều nguồn, có cả Kilo/OVH', async () => {
  const { models } = await import('../lib/openrouter.mjs');
  const ids = (await models()).map((x) => x.id);
  assert.ok(ids.includes('big'));
  assert.ok(ids.includes('kilo:kilo-auto/free'));
  assert.ok(ids.includes('ovh:Qwen3.8-27B'));
});
