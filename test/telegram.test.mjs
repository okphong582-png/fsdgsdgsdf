import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Telegram, esc, chunk } from '../lib/telegram.mjs';

function server(handler) {
  const rec = [];
  const srv = http.createServer(async (q, s) => {
    let b = ''; const ct = q.headers['content-type'] || '';
    const bufs = []; for await (const c of q) bufs.push(c);
    const raw = Buffer.concat(bufs);
    if (!ct.startsWith('multipart')) b = raw.length ? JSON.parse(raw.toString()) : {};
    const entry = { method: q.url.split('/').pop(), url: q.url, t: Date.now(), body: b, ct, raw };
    rec.push(entry);
    const r = handler ? handler(entry, rec.length) : null;
    if (r && r.status) { s.writeHead(r.status, { 'content-type': 'application/json' }); return s.end(JSON.stringify({ ok: false, description: r.desc || 'x', parameters: r.params })); }
    s.end(JSON.stringify({ ok: true, result: r?.result ?? { message_id: rec.length } }));
  });
  return new Promise((res) => srv.listen(0, () => res({ rec, url: `http://localhost:${srv.address().port}`, close: () => { srv.close(); srv.closeAllConnections(); } })));
}

test('esc và chunk', () => {
  assert.equal(esc('a<b>&"c"'), 'a&lt;b&gt;&amp;"c"');
  const parts = chunk('x'.repeat(10000), 3900);
  assert.ok(parts.every((p) => p.length <= 3900) && parts.join('').length === 10000);
  const nl = chunk('aaaa\nbbbb\ncccc', 6);
  assert.ok(nl.every((p) => p.length <= 6));
});

test('giãn nhịp toàn bot và theo từng chat', async () => {
  process.env.MIZZE_GLOBAL_GAP = '30'; process.env.MIZZE_CHAT_GAP = '120';
  const s = await server();
  const tg = new Telegram('T', { base: s.url });
  await tg.send(0, 'warm'); // hâm nóng kết nối để đo cho ổn định
  s.rec.length = 0;
  await Promise.all([tg.send(1, 'a'), tg.send(1, 'b'), tg.send(2, 'c'), tg.send(3, 'd'), tg.send(2, 'e')]);
  await new Promise((r) => setTimeout(r, 100));
  const times = s.rec.map((r) => r.t).sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 22, `khe toàn cục ${times[i] - times[i - 1]}ms`);
  const c2 = s.rec.filter((r) => r.body.chat_id === 2).map((r) => r.t).sort((a, b) => a - b);
  assert.ok(c2[1] - c2[0] >= 100, `khe chat ${c2[1] - c2[0]}ms`);
  delete process.env.MIZZE_GLOBAL_GAP; delete process.env.MIZZE_CHAT_GAP;
  s.close();
});

test('gặp 429 thì đợi retry_after rồi gửi lại', async () => {
  const s = await server((e, n) => (e.method === 'sendMessage' && n === 1 ? { status: 429, params: { retry_after: 0 } } : null));
  const tg = new Telegram('T', { base: s.url });
  const r = await tg.send(9, 'hi');
  assert.ok(r.message_id);
  assert.equal(s.rec.filter((x) => x.method === 'sendMessage').length, 2);
  s.close();
});

test('gửi file dạng multipart, có tên file', async () => {
  const s = await server();
  const tg = new Telegram('T', { base: s.url });
  await tg.sendFile(5, Buffer.from('NOIDUNG'), 'ketqua.txt', { caption: 'x' });
  const doc = s.rec.find((r) => r.method === 'sendDocument');
  assert.ok(doc && doc.ct.startsWith('multipart/form-data'));
  assert.match(doc.raw.toString('latin1'), /filename="ketqua\.txt"/);
  assert.match(doc.raw.toString('latin1'), /NOIDUNG/);
  s.close();
});

test('getUpdates gửi đúng offset', async () => {
  const s = await server((e) => (e.method === 'getUpdates' ? { result: [{ update_id: 7 }] } : null));
  const tg = new Telegram('T', { base: s.url });
  const up = await tg.getUpdates(42, 0);
  assert.equal(up[0].update_id, 7);
  assert.equal(s.rec[0].body.offset, 42);
  s.close();
});
