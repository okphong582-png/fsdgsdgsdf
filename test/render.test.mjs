// Kiểm tra render: suy nghĩ, chạy code, gửi file, đổi nguồn — chạy agent + sandbox thật, model giả.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startModel, FakeTG } from './helpers.mjs';

let agent, store, render, m;

before(async () => {
  m = startModel();
  const url = await m.url;
  const DATA = mkdtempSync(path.join(tmpdir(), 'mizze-'));
  const brain = path.join(DATA, 'brain.txt');
  writeFileSync(brain, 'Bạn là trợ lý test.');
  Object.assign(process.env, {
    OPENROUTER_BASE: url, KILO_BASE: `${url}/kilo`, OVH_BASE: `${url}/ovh`,
    OPENROUTER_API_KEY: 'k', AI_CHAT_NO_WARM: '1', AI_CHAT_DATA: DATA, MIZZE_BRAIN: brain, MIZZE_EDIT_MS: '10',
  });
  agent = await import('../lib/agent.mjs');
  store = await import('../lib/store.mjs');
  render = await import('../lib/render.mjs');
});
after(() => m.close());

async function turn(tg, text, { opts = { model: 'big' }, think = true } = {}) {
  const chat = await store.create();
  await agent.send(chat, { text, files: [], opts });
  await render.renderTurn(tg, 1, chat, { showThinking: think });
  return chat;
}

test('trả lời thường, thoát HTML an toàn', async () => {
  m.script = () => ({ text: 'Xin <chào> bạn & cả nhà' });
  const tg = new FakeTG();
  await turn(tg, 'hi');
  const all = tg.all();
  assert.match(all, /Xin &lt;chào&gt; bạn &amp; cả nhà/);
  assert.ok(!all.includes('<chào>'));
  assert.ok(tg.actions >= 1);
});

test('hiện suy nghĩ, chạy code, gửi file kết quả', async () => {
  m.seen = [];
  m.script = (b, n) => [
    { think: 'mình sẽ ghi file rồi tính 2+2', tools: [['write_file', { path: 'kq.txt', content: 'KETQUA' }], ['run_code', { language: 'javascript', code: 'console.log(2+2)' }]] },
    { text: 'Xong rồi nhé, xem file kq.txt.' },
  ][n - 1];
  const tg = new FakeTG();
  await turn(tg, 'làm đi');
  const all = tg.all();
  assert.match(all, /Suy nghĩ/);
  assert.match(all, /mình sẽ ghi file/);
  assert.match(all, /Chạy javascript/);
  assert.match(all, /\b4\b/); // kết quả in ra
  assert.match(all, /Xong rồi nhé/);
  const f = tg.files.find((x) => x.name === 'kq.txt');
  assert.ok(f, 'đã gửi file kq.txt');
  assert.equal(f.content, 'KETQUA');
});

test('ẩn suy nghĩ khi tắt', async () => {
  m.script = () => ({ think: 'nghĩ thầm', text: 'Trả lời công khai' });
  const tg = new FakeTG();
  await turn(tg, 'hi', { think: false });
  const all = tg.all();
  assert.match(all, /Trả lời công khai/);
  assert.ok(!all.includes('nghĩ thầm') && !all.includes('Suy nghĩ'));
});

test('hết lượt nguồn này thì sang nguồn khác, báo cho người dùng', async () => {
  m.seen = [];
  m.script = (b) => (b.src === 'or' ? { status: 429, message: 'Rate limit exceeded: free-models-per-day' } : { text: 'trả lời từ Kilo' });
  const tg = new FakeTG();
  await turn(tg, 'hi', { opts: { model: 'particle-ai/particle-1:free' } });
  const all = tg.all();
  assert.match(all, /trả lời từ Kilo/);
  assert.match(all, /hết lượt/);
  assert.deepEqual(m.seen.map((b) => b.src), ['or', 'kilo']);
  assert.equal(m.seen[1].auth, undefined); // không gửi key sang Kilo
});
