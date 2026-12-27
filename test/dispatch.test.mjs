import test from 'node:test';
import assert from 'node:assert/strict';
import { Dispatcher } from '../lib/dispatch.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('không chạy quá số lượt song song cho phép', async () => {
  let active = 0, peak = 0, done = 0;
  const d = new Dispatcher({ concurrency: 4, handle: async () => { peak = Math.max(peak, ++active); await sleep(15); active--; done++; } });
  for (let i = 0; i < 50; i++) d.submit(`chat${i}`, {});
  while (done < 50) await sleep(5);
  assert.equal(peak, 4, `đỉnh ${peak}`);
  assert.deepEqual(d.stats(), { active: 0, waiting: 0, chats: 0, queued: 0 });
});

test('mỗi cuộc chat xử lý tuần tự, đúng thứ tự', async () => {
  const order = [];
  const d = new Dispatcher({ concurrency: 10, handle: async (key, job) => { await sleep(job.n % 2 ? 20 : 5); order.push(`${key}:${job.n}`); } });
  for (let n = 0; n < 5; n++) d.submit('A', { n });
  for (let n = 0; n < 5; n++) d.submit('B', { n });
  while (order.length < 10) await sleep(5);
  const a = order.filter((x) => x.startsWith('A:'));
  const b = order.filter((x) => x.startsWith('B:'));
  assert.deepEqual(a, ['A:0', 'A:1', 'A:2', 'A:3', 'A:4']);
  assert.deepEqual(b, ['B:0', 'B:1', 'B:2', 'B:3', 'B:4']);
});

test('1.000 người nhắn cùng lúc: tải nổi, không vượt mức, xong hết', async () => {
  let active = 0, peak = 0, done = 0;
  const d = new Dispatcher({ concurrency: 12, handle: async () => { peak = Math.max(peak, ++active); await sleep(1); active--; done++; } });
  const t0 = Date.now();
  for (let i = 0; i < 1000; i++) d.submit(`user${i}`, { i });
  const s0 = d.stats();
  assert.ok(s0.active + s0.waiting + s0.queued >= 900, `đã nhận hết ngay (${JSON.stringify(s0)})`);
  assert.equal(s0.chats, 1000);
  while (done < 1000) await sleep(5);
  assert.equal(done, 1000);
  assert.ok(peak <= 12, `đỉnh ${peak}`);
  assert.ok(Date.now() - t0 < 5000, 'xong trong thời gian hợp lý');
  assert.equal(d.stats().chats, 0);
});

test('một việc lỗi không làm kẹt cả hàng', async () => {
  let done = 0;
  const d = new Dispatcher({ concurrency: 2, handle: async (k, job) => { if (job.bad) throw new Error('x'); await sleep(2); done++; } });
  d.submit('A', { bad: true });
  d.submit('A', {});
  d.submit('B', {});
  while (done < 2) await sleep(5);
  assert.equal(done, 2);
});
