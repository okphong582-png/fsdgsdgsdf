// Lớp gọi Telegram Bot API, có bộ điều tiết nhịp để không vượt giới hạn khi nhiều người nhắn cùng lúc.
// Telegram cho khoảng 30 tin/giây toàn bot và ~1 tin/giây mỗi cuộc chat; ta giữ dưới mức đó.
import { promises as fs } from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Telegram {
  constructor(token, { base } = {}) {
    if (!token) throw new Error('Thiếu TELEGRAM_BOT_TOKEN');
    this.token = token;
    this.base = (base || process.env.TELEGRAM_BASE || 'https://api.telegram.org').replace(/\/$/, '');
    this.globalGap = Number(process.env.MIZZE_GLOBAL_GAP) || 40; // ~25 lệnh/giây toàn bot
    this.chatGap = Number(process.env.MIZZE_CHAT_GAP) || 1100; // mỗi cuộc chat
    this.q = [];
    this.lastChat = new Map();
    this.lastGlobal = 0;
    this.pumping = false;
  }

  api(method) { return `${this.base}/bot${this.token}/${method}`; }
  fileUrl(p) { return `${this.base}/file/bot${this.token}/${p}`; }

  // Xếp lệnh vào hàng; bộ bơm chọn lệnh của cuộc chat nào đã đủ giãn cách để gửi, tránh nghẽn đầu hàng.
  call(method, params, { chat } = {}) {
    return new Promise((resolve, reject) => {
      this.q.push({ method, params, chat: chat != null ? String(chat) : null, resolve, reject });
      this.pump();
    });
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.q.length) {
        const now = Date.now();
        let idx = -1, wait = Infinity;
        for (let i = 0; i < this.q.length; i++) {
          const t = this.q[i];
          const ready = t.chat ? (this.lastChat.get(t.chat) || 0) + this.chatGap : 0;
          const due = Math.max(ready, this.lastGlobal + this.globalGap);
          if (due <= now) { idx = i; break; }
          wait = Math.min(wait, due - now);
        }
        if (idx < 0) { await sleep(Math.min(wait, 500)); continue; }
        const t = this.q.splice(idx, 1)[0];
        this.lastGlobal = Date.now();
        if (t.chat) this.lastChat.set(t.chat, this.lastGlobal);
        // Bắn đi, không chờ xong: giữ nhịp đều và cho nhiều request chạy song song.
        this.request(t.method, t.params).then(t.resolve, t.reject);
      }
    } finally { this.pumping = false; }
  }

  async request(method, params, tries = 4) {
    for (let n = 1; ; n++) {
      let res;
      try {
        res = await fetch(this.api(method), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        if (n >= tries) throw e;
        await sleep(500 * n); continue;
      }
      const data = await res.json().catch(() => ({}));
      if (data.ok) return data.result;
      const retry = data.parameters?.retry_after;
      if (res.status === 429 && retry != null && n < tries + 2) { await sleep((retry + 0.5) * 1000); continue; }
      if (res.status >= 500 && n < tries) { await sleep(500 * n); continue; }
      const err = new Error(`Telegram ${method} lỗi ${res.status}: ${data.description || ''}`);
      err.status = res.status; err.description = data.description || '';
      throw err;
    }
  }

  // Tiện ích hay dùng. Nếu Telegram chê HTML (thẻ lạ/không hỗ trợ) thì gửi lại dạng thường, đừng để mất tin.
  _send(method, params, chat) {
    return this.call(method, params, { chat }).catch((e) => {
      if (e.status === 400 && /can't parse|entit|tag|unsupported|blockquote/i.test(e.description || '')) {
        console.error(`Telegram chê HTML (${e.description}); gửi lại dạng thường.`);
        const { parse_mode, ...p } = params;
        p.text = String(p.text).replace(/<[^>]+>/g, '');
        return this.call(method, p, { chat });
      }
      throw e;
    });
  }
  send(chat, text, extra = {}) { return this._send('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra }, chat); }
  edit(chat, messageId, text, extra = {}) { return this._send('editMessageText', { chat_id: chat, message_id: messageId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra }, chat); }
  action(chat, action = 'typing') { return this.call('sendChatAction', { chat_id: chat, action }, { chat }).catch(() => {}); }

  async sendFile(chat, buffer, filename, { photo = false, caption } = {}) {
    const form = new FormData();
    form.append('chat_id', String(chat));
    if (caption) { form.append('caption', caption); form.append('parse_mode', 'HTML'); }
    const field = photo ? 'photo' : 'document';
    form.append(field, new Blob([buffer]), filename);
    // Gửi file đi qua cùng bộ điều tiết (một khe) để vẫn tôn trọng nhịp mỗi cuộc chat.
    return this.call(photo ? 'sendPhoto' : 'sendDocument', form, { chat });
  }

  // getUpdates gọi thẳng, không qua bộ điều tiết (nó là vòng lấy tin, không phải gửi).
  async getUpdates(offset, timeout = 30) {
    const res = await fetch(this.api('getUpdates'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ offset, timeout, allowed_updates: ['message'] }),
      signal: AbortSignal.timeout((timeout + 15) * 1000),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`getUpdates lỗi: ${data.description}`);
    return data.result;
  }

  async getFileInfo(fileId) { return this.call('getFile', { file_id: fileId }); }
  async download(filePath) {
    const res = await fetch(this.fileUrl(filePath), { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`Tải file lỗi ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  async setCommands(commands) { return this.request('setMyCommands', { commands }).catch(() => {}); }
  async me() { return this.request('getMe'); }
}

// request() nhận FormData thì đừng ép JSON: ghi đè nhẹ cho sendFile.
const _request = Telegram.prototype.request;
Telegram.prototype.request = function (method, params, tries) {
  if (params instanceof FormData) return rawForm.call(this, method, params, tries || 4);
  return _request.call(this, method, params, tries);
};
async function rawForm(method, form, tries) {
  for (let n = 1; ; n++) {
    let res;
    try { res = await fetch(this.api(method), { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) }); }
    catch (e) { if (n >= tries) throw e; await new Promise((r) => setTimeout(r, 500 * n)); continue; }
    const data = await res.json().catch(() => ({}));
    if (data.ok) return data.result;
    const retry = data.parameters?.retry_after;
    if (res.status === 429 && retry != null && n < tries + 2) { await new Promise((r) => setTimeout(r, (retry + 0.5) * 1000)); continue; }
    if (res.status >= 500 && n < tries) { await new Promise((r) => setTimeout(r, 500 * n)); continue; }
    throw new Error(`Telegram ${method} lỗi ${res.status}: ${data.description || ''}`);
  }
}

// Thoát ký tự cho parse_mode HTML của Telegram.
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Cắt chuỗi thành nhiều mẩu <= max (Telegram giới hạn 4096), cố cắt ở xuống dòng. */
export function chunk(text, max = 3900) {
  const out = [];
  let s = text;
  while (s.length > max) {
    let at = s.lastIndexOf('\n', max);
    if (at < max * 0.5) at = max;
    out.push(s.slice(0, at));
    s = s.slice(at).replace(/^\n/, '');
  }
  if (s) out.push(s);
  return out;
}
