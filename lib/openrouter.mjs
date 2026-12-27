// Gọi model: OpenRouter (cần key), Kilo và OVHcloud (dùng ẩn danh, không cần tài khoản).
// Mã model của hai nguồn sau có tiền tố "kilo:" và "ovh:".
const BASE = process.env.OPENROUTER_BASE || 'https://openrouter.ai/api/v1';
const headers = () => ({ Authorization: `Bearer ${process.env.OPENROUTER_API_KEY || ''}`, 'Content-Type': 'application/json', 'X-Title': 'AI Chat' });
const PLAIN = { 'Content-Type': 'application/json' }; // key OpenRouter không bao giờ gửi sang nguồn khác
const SOURCES = {
  or: { name: 'OpenRouter', base: BASE, headers },
  kilo: { name: 'Kilo', base: process.env.KILO_BASE || 'https://api.kilo.ai/api/gateway', headers: () => PLAIN },
  ovh: { name: 'OVHcloud', base: process.env.OVH_BASE || 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1', headers: () => PLAIN },
};
const srcOf = (id) => (/^(kilo|ovh):/.exec(id)?.[1] ?? 'or');
const rawId = (id) => id.replace(/^(kilo|ovh):/, '');
// OVHcloud cho gọi ẩn danh 2 lượt/phút với model này, mỗi lần tối đa 1.000 ký tự (đo ngày 27/12/2026): chỉ hợp hỏi đáp ngắn,
// không đủ chỗ cho công cụ. Các model khác của họ chỉ 1 lượt/năm nên không liệt kê.
const OVH_OK = { 'Qwen3.8-27B': { mini: 1000, image: false } };
const IDLE_MS = Number(process.env.AI_CHAT_IDLE_MS) || 120_000;

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'loi', retryAfter = 0, retry = false } = {}) {
    super(message);
    Object.assign(this, { status, code, retryAfter, retry });
  }
}

const getList = async (src) => {
  const r = await fetch(`${SOURCES[src].base}/models`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${src} ${r.status}`);
  return (await r.json()).data;
};
const shape = (m, src) => ({
  id: src === 'or' ? m.id : `${src}:${m.id}`,
  source: SOURCES[src].name,
  name: m.name || m.id,
  ctx: m.top_provider?.context_length || m.context_length || 32_000,
  maxOut: m.top_provider?.max_completion_tokens || null,
  in: Number(m.pricing.prompt) * 1e6,
  out: Number(m.pricing.completion) * 1e6,
  free: Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0,
  image: !!m.architecture?.input_modalities?.includes('image'),
  reasoning: !!m.supported_parameters?.includes('reasoning'),
  created: m.created || 0,
});
const usable = (m) => m.supported_parameters?.includes('tools') && m.architecture?.output_modalities?.includes('text') !== false
  && !/:batch$/.test(m.id) && m.id !== 'scaledown/toolcall:free' && Number(m.pricing?.prompt) >= 0;
const LISTS = {
  // Không có key OpenRouter thì bỏ hẳn nguồn này, chỉ dùng Kilo/OVHcloud miễn phí.
  or: async () => (process.env.OPENROUTER_API_KEY ? (await getList('or')).filter(usable).map((m) => shape(m, 'or')) : []),
  // Kilo chỉ cho dùng ẩn danh các model có đuôi "free".
  kilo: async () => (await getList('kilo')).filter((m) => usable(m) && /[:/]free$/.test(m.id) && !m.id.startsWith('openrouter/')).map((m) => shape(m, 'kilo')),
  ovh: async () => (await getList('ovh')).filter((m) => OVH_OK[m.id]).map((m) => ({ ...shape({ ...m, pricing: { prompt: 0, completion: 0 } }, 'ovh'), ...OVH_OK[m.id] })),
};
const cache = { or: { at: 0, list: [] }, kilo: { at: 0, list: [] }, ovh: { at: 0, list: [] } };
export async function models() {
  await Promise.all(Object.entries(cache).map(async ([src, c]) => {
    if (Date.now() < c.at) return;
    // Nguồn nào lỗi thì dùng tạm danh sách cũ, một phút sau thử lại.
    try { c.list = await LISTS[src](); c.at = Date.now() + 3600_000; } catch { c.at = Date.now() + 60_000; }
  }));
  const all = Object.values(cache).flatMap((c) => c.list);
  if (!all.length) { for (const c of Object.values(cache)) c.at = 0; throw new ApiError('Không tải được danh sách model. Kiểm tra mạng rồi thử lại.'); }
  return all;
}

export async function account() {
  const get = async (p) => {
    const r = await fetch(`${BASE}${p}`, { headers: headers(), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw explain(r.status, await r.text());
    return (await r.json()).data;
  };
  const [k, c] = await Promise.all([get('/key'), get('/credits').catch(() => null)]);
  const left = k.free_model_daily_requests?.remaining;
  if (left > 0) blocked.delete('or'); else if (left === 0) blocked.set('or', nextDay());
  return {
    free: k.free_model_daily_requests || null,
    credit: c ? c.total_credits - c.total_usage : null,
    spentToday: k.usage_daily ?? null,
    keyLeft: k.limit_remaining ?? null,
  };
}

function explain(status, text, res, src = 'or') {
  const { name } = SOURCES[src];
  let err = {};
  try { err = JSON.parse(text).error || {}; } catch { /* không phải JSON */ }
  const raw = [err.message, typeof err.metadata?.raw === 'string' ? err.metadata.raw : ''].filter(Boolean).join(' · ') || text.slice(0, 300);
  const ra = Number(res?.headers.get('retry-after')) || 0;
  const reset = Number(err.metadata?.headers?.['X-RateLimit-Reset']) || 0;
  const retryAfter = ra || (reset ? Math.max(0, (reset - Date.now()) / 1000) : 0);
  if (status === 401 && src === 'or') return new ApiError('OpenRouter không nhận API key. Kiểm tra lại OPENROUTER_API_KEY trong file .env.', { status, code: 'key' });
  if (status === 402) return new ApiError('Tài khoản OpenRouter hết credit cho model này. Nạp thêm credit hoặc chọn model miễn phí.', { status, code: 'credit' });
  if (status === 403) return new ApiError(`${name} từ chối yêu cầu: ${raw}`, { status, code: 'tu-choi' });
  if (status === 404 || status === 410) return Object.assign(new ApiError('Model này đang không dùng được ở phía nhà cung cấp. Hãy chọn model khác.', { status, code: 'hong' }), { provider: err.metadata?.provider_name });
  if (status === 429 && src !== 'or' && (retryAfter > 90 || err.code === 'PROMOTION_MODEL_LIMIT_REACHED')) return new ApiError(`${name} đã hết lượt miễn phí không cần tài khoản. Thử lại sau, hoặc chọn model khác.`, { status, code: 'het-luot', retryAfter });
  if (status === 429 && /per-day|daily/i.test(raw)) return new ApiError('Đã dùng hết lượt model miễn phí hôm nay. Lượt được cấp lại lúc 7 giờ sáng (giờ Việt Nam), hoặc nạp credit để dùng tiếp.', { status, code: 'het-luot' });
  if (status === 429) return new ApiError('Model đang quá tải. Đợi một chút rồi thử lại, hoặc đổi model khác.', { status, code: 'nghen', retry: true, retryAfter });
  if (status === 400 && src === 'ovh' && /too long/i.test(text)) return new ApiError('OVHcloud chỉ nhận tin nhắn ngắn khi không có tài khoản. Chọn model của Kilo để gửi dài hơn.', { status });
  if (status === 400 && /context|too long|maximum.*tokens/i.test(raw)) return new ApiError('Nội dung vượt quá context của model.', { status, code: 'context' });
  if (status === 408 || status >= 500) return new ApiError(`Máy chủ của model gặp lỗi (${status}).`, { status, code: 'may-chu', retry: true, retryAfter });
  return new ApiError(`${name} báo lỗi ${status}: ${raw}`, { status });
}

const sleep = (ms, signal) => new Promise((res, rej) => {
  if (signal?.aborted) return rej(signal.reason);
  const t = setTimeout(() => { signal?.removeEventListener('abort', no); res(); }, ms);
  const no = () => { clearTimeout(t); rej(signal.reason); };
  signal?.addEventListener('abort', no, { once: true });
});

// Model mà nhà cung cấp đã gỡ hoặc tắt (404) dù vẫn được liệt kê: né trong 20 phút rồi mới thử lại.
const down = new Map();
export const isDown = (id) => (down.get(id) || 0) > Date.now();
const DOWN_MS = 20 * 60_000;
// Model (hoặc cả nguồn: 'or', 'kilo') đang nghẽn hay hết lượt, tới lúc nào thì dùng lại được.
const blocked = new Map();
const nextDay = () => new Date().setUTCHours(24, 0, 0, 0);
const freeAt = (id) => {
  const src = srcOf(id);
  const whole = src === 'kilo' || (src === 'or' && /:free$/.test(id)) ? blocked.get(src) || 0 : 0;
  return Math.max(down.get(id) || 0, blocked.get(id) || 0, whole);
};
const block = (key, ms) => blocked.set(key, Math.max(blocked.get(key) || 0, Date.now() + ms));

/** Lỗi 404 không ghi rõ model nào: đoán theo tên nhà cung cấp, chỉ chắc chắn khi khớp đúng một model. */
function culprit(sent, provider) {
  if (sent.length === 1) return { id: sent[0], sure: true };
  const key = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  const hit = provider ? sent.filter((id) => key(id.split('/')[0]) === key(provider)) : [];
  return { id: hit[0] || sent[0], sure: hit.length === 1 };
}

const roughTokens = (messages) => JSON.stringify(messages, (k, v) => (k === 'image_url' ? 'x'.repeat(4000) : v)).length / 2.6;

/** Sinh ra từng mẩu {delta, finish, usage, model}. Chỉ thử lại khi chưa nhận được chữ nào.
 *  backups: [{id, ctx}]. Model nào nghẽn, hỏng hay hết lượt thì chuyển ngay sang model kế; chỉ đợi khi mọi model đều bận. */
export async function* stream({ backups = [], ...body }, { signal, onRetry, tries = 5 } = {}) {
  const need = backups.length ? roughTokens(body.messages) : 0;
  const all = [body.model, ...backups.filter((b) => b.ctx * 0.85 > need).map((b) => b.id)];
  const gone = new Set(), fails = new Map();
  let first = null, waits = 0;
  for (let turn = 0; ; turn++) {
    const left = all.filter((id) => !gone.has(id));
    // Model ít hỏng nhất trong lượt gọi này được thử trước.
    const ready = left.filter((id) => freeAt(id) <= Date.now()).sort((a, b) => (fails.get(a) || 0) - (fails.get(b) || 0));
    if (!ready.length && !first) ready.push(body.model);
    if (!ready.length || turn > all.length + 8) {
      const wait = Math.min(...left.map(freeAt)) - Date.now();
      if (!left.length || ++waits >= tries || wait > 90_000 || turn > all.length + 8) throw first;
      const ms = Math.max(wait, 0) + 100;
      onRetry?.({ n: waits, wait: ms, message: first.message });
      await sleep(ms, signal);
      continue;
    }
    const src = srcOf(ready[0]);
    // OpenRouter nhận tối đa 3 model một lần và tự chuyển giữa chúng.
    const sent = src === 'or' ? ready.filter((id) => srcOf(id) === 'or').slice(0, 3) : [ready[0]];
    let got = false;
    try {
      for await (const part of once(sent, body, signal)) {
        if (part.delta && (part.delta.content || part.delta.reasoning || part.delta.reasoning_details?.length || part.delta.tool_calls)) got = true;
        yield part;
      }
      return;
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      const err = e instanceof ApiError ? e : new ApiError(`Mất kết nối tới ${SOURCES[src].name}.`, { code: 'mang', retry: true });
      if (got) throw err;
      const mine = sent.includes(body.model);
      if (mine || !first) first = err;
      if (mine && err.code === 'context') throw err;
      for (const id of sent) fails.set(id, (fails.get(id) || 0) + 1);
      if (err.code === 'hong') {
        const { id, sure } = culprit(sent, err.provider);
        gone.add(id);
        if (sure) down.set(id, Date.now() + DOWN_MS);
        if (all.length > 1) onRetry?.({ gone: id });
      } else if (err.code === 'het-luot') {
        if (src === 'or') blocked.set('or', nextDay());
        else block(src === 'kilo' ? 'kilo' : sent[0], (err.retryAfter > 90 ? err.retryAfter : 900) * 1000);
        for (const id of sent) gone.add(id);
        if (all.some((id) => !gone.has(id) && freeAt(id) <= Date.now())) onRetry?.({ out: SOURCES[src].name });
      } else if (err.retry) {
        const ms = err.retryAfter ? err.retryAfter * 1000 + 250 : Math.min(1000 * 2 ** waits, 15_000) * (0.75 + Math.random() / 2);
        for (const id of sent) block(id, ms);
      } else if (err.code === 'key' || err.code === 'credit') {
        for (const id of all) if (srcOf(id) === src) gone.add(id);
      } else for (const id of sent) gone.add(id);
    }
  }
}

/** OVHcloud chỉ hiểu các trường chuẩn của OpenAI. */
function forSource(src, sent, body) {
  if (src === 'or') return { ...body, model: sent[0], ...(sent.length > 1 && { models: sent }), stream: true };
  if (src === 'kilo') return { ...body, model: rawId(sent[0]), stream: true };
  const { messages, tools } = body;
  return { model: rawId(sent[0]), messages: messages.map(({ reasoning_details, ...m }) => m), ...(tools && { tools }), stream: true, stream_options: { include_usage: true } };
}

async function* once(sent, body, signal) {
  const src = srcOf(sent[0]);
  const idle = new AbortController();
  let timer;
  const kick = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), IDLE_MS); };
  kick();
  try {
    const res = await fetch(`${SOURCES[src].base}/chat/completions`, {
      method: 'POST', headers: SOURCES[src].headers(), body: JSON.stringify(forSource(src, sent, body)),
      signal: signal ? AbortSignal.any([signal, idle.signal]) : idle.signal,
    });
    if (!res.ok) throw explain(res.status, await res.text(), res, src);
    const dec = new TextDecoder();
    let buf = '', ended = false;
    const parse = (line) => {
      if (!line.startsWith('data:')) return null;
      const s = line.slice(5).trim();
      if (s === '[DONE]') { ended = true; return null; }
      if (!s) return null;
      const j = JSON.parse(s);
      if (j.error) throw explain(Number(j.error.code) || 502, JSON.stringify(j), null, src);
      const c = j.choices?.[0];
      if (c?.finish_reason) ended = true;
      return { delta: c?.delta, finish: c?.finish_reason, usage: j.usage, model: src === 'or' ? j.model : sent[0] };
    };
    for await (const chunk of res.body) {
      kick();
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const part = parse(buf.slice(0, i).trimEnd());
        buf = buf.slice(i + 1);
        if (part) yield part;
      }
    }
    if (buf.trim()) { const part = parse(buf.trim()); if (part) yield part; }
    if (!ended) throw new ApiError('Kết nối bị ngắt giữa chừng.', { code: 'mang', retry: true });
  } finally { clearTimeout(timer); }
}

/** Gọi một lần, lấy trọn câu trả lời (dùng cho tóm tắt và chia nhỏ tài liệu). */
export async function complete(body, opts) {
  let text = '', usage = null, finish = null;
  for await (const p of stream(body, opts)) {
    if (p.delta?.content) text += p.delta.content;
    if (p.usage) usage = p.usage;
    if (p.finish) finish = p.finish;
  }
  return { text, usage, finish };
}
