// Khung giả lập dùng cho test: KHÔNG import lib (để test tự đặt biến môi trường rồi mới import động).
import http from 'node:http';

export const model = (id, ctx, extra = {}) => ({
  id, name: id, context_length: ctx, top_provider: { context_length: ctx },
  pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools', 'reasoning'],
  architecture: { input_modalities: ['text'], output_modalities: ['text'] }, ...extra,
});

/** Máy chủ model giả (giống OpenRouter/Kilo/OVH): trả SSE có suy nghĩ, tool_calls, lỗi. */
export function startModel() {
  const h = { script: () => ({ text: 'chào' }), seen: [] };
  const srv = http.createServer(async (q, s) => {
    if (q.url === '/models') return s.end(JSON.stringify({ data: [model('big', 1e6), model('small', 20000), model('particle-ai/particle-1:free', 1e6)] }));
    if (q.url === '/kilo/models') return s.end(JSON.stringify({ data: [model('particle-ai/particle-1:free', 1e6), model('kilo-auto/free', 256000)] }));
    if (q.url === '/ovh/models') return s.end(JSON.stringify({ data: [{ id: 'Qwen3.8-27B', context_length: 262144 }] }));
    if (q.url === '/key') return s.end(JSON.stringify({ data: { free_model_daily_requests: { used: 0, limit: 50, remaining: 40 } } }));
    if (q.url === '/credits') return s.end(JSON.stringify({ data: { total_credits: 0, total_usage: 0 } }));
    const src = /^\/(kilo|ovh)\//.exec(q.url)?.[1] ?? 'or';
    let b = ''; q.setEncoding('utf8'); for await (const c of q) b += c;
    b = JSON.parse(b); b.src = src; b.auth = q.headers.authorization; h.seen.push(b);
    const r = await h.script(b, h.seen.length);
    if (r.status) { s.writeHead(r.status, { 'retry-after': r.after ?? '1', 'content-type': 'application/json' }); return s.end(JSON.stringify({ error: { message: r.message || 'x', code: r.code, metadata: r.meta } })); }
    s.writeHead(200, { 'content-type': 'text/event-stream' });
    const w = (o) => s.write(`data: ${JSON.stringify(o)}\n\n`);
    for (const piece of (r.think || '').match(/.{1,6}/gs) || []) w({ choices: [{ delta: { reasoning: piece } }] });
    const text = r.text || '';
    for (let i = 0; i < text.length; i += 7) w({ model: b.model, choices: [{ delta: { content: text.slice(i, i + 7) } }] });
    (r.tools || []).forEach(([name, args], i) => { const a = typeof args === 'string' ? args : JSON.stringify(args); w({ choices: [{ delta: { tool_calls: [{ index: i, id: `c${h.seen.length}_${i}`, function: { name, arguments: a } }] } }] }); });
    w({ choices: [{ delta: {}, finish_reason: r.finish || (r.tools ? 'tool_calls' : 'stop') }] });
    w({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5, cost: 0.001 } });
    s.end('data: [DONE]\n\n');
  });
  h.srv = srv; h.close = () => { srv.close(); srv.closeAllConnections(); };
  h.url = new Promise((res) => srv.listen(0, () => res(`http://localhost:${srv.address().port}`)));
  return h;
}

/** Telegram giả: ghi lại các lệnh gửi, phục vụ tải file. */
export function startTelegram() {
  const h = { sends: [], edits: [], docs: [], actions: [], files: {} };
  const srv = http.createServer(async (q, s) => {
    const ok = (result) => s.end(JSON.stringify({ ok: true, result }));
    if (q.url.startsWith('/file/')) { const p = q.url.replace(/^\/file\/bot[^/]+\//, ''); s.writeHead(200); return s.end(h.files[p] || Buffer.from('')); }
    const method = q.url.split('/').pop();
    if (q.headers['content-type']?.startsWith('multipart/form-data')) {
      const bufs = []; for await (const c of q) bufs.push(c);
      const raw = Buffer.concat(bufs); const name = /filename="([^"]*)"/.exec(raw.toString('latin1'))?.[1];
      h.docs.push({ method, name, size: raw.length });
      return ok({ message_id: h.sends.length + h.docs.length + 1 });
    }
    let b = ''; q.setEncoding('utf8'); for await (const c of q) b += c; b = b ? JSON.parse(b) : {};
    if (method === 'getMe') return ok({ id: 1, username: 'mizze_test_bot' });
    if (method === 'setMyCommands') return ok(true);
    if (method === 'sendChatAction') { h.actions.push(b); return ok(true); }
    if (method === 'sendMessage') { const m = { message_id: 100 + h.sends.length, chat_id: b.chat_id, text: b.text }; h.sends.push(m); return ok(m); }
    if (method === 'editMessageText') { h.edits.push(b); const m = h.sends.find((x) => x.message_id === b.message_id); if (m) m.text = b.text; return ok(true); }
    if (method === 'getFile') return ok({ file_path: `docs/${b.file_id}` });
    return ok(true);
  });
  h.srv = srv; h.close = () => { srv.close(); srv.closeAllConnections(); };
  h.url = new Promise((res) => srv.listen(0, () => res(`http://localhost:${srv.address().port}`)));
  h.text = () => h.sends.map((m) => m.text).join('\n---\n');
  return h;
}

/** Telegram giả dạng đối tượng (không qua HTTP) cho test render. */
export class FakeTG {
  constructor() { this.msgs = []; this.files = []; this.actions = 0; this._id = 0; }
  async action() { this.actions++; }
  async send(chat, text) { const m = { message_id: ++this._id, chat, text }; this.msgs.push(m); return m; }
  async edit(chat, id, text) { const m = this.msgs.find((x) => x.message_id === id); if (m) m.text = text; return {}; }
  async sendFile(chat, buf, name, o = {}) { this.files.push({ name, size: buf.length, caption: o.caption, photo: !!o.photo, content: buf.toString('utf8') }); return {}; }
  all() { return this.msgs.map((m) => m.text).join('\n---\n'); }
}
