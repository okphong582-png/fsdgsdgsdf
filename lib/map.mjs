// Gắn mỗi cuộc chat Telegram với một cuộc chat trong kho (có lịch sử + thư mục làm việc riêng).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHATS } from './sandbox.mjs';
import * as store from './store.mjs';

const FILE = path.join(path.dirname(CHATS), 'tgmap.json');
let map = {};
try { map = JSON.parse(await fs.readFile(FILE, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') console.error('tgmap:', e.message); }

let saving = null, again = false;
function save() {
  if (saving) { again = true; return saving; }
  saving = (async () => {
    try {
      do {
        again = false;
        await fs.writeFile(`${FILE}.tmp`, JSON.stringify(map));
        await fs.rename(`${FILE}.tmp`, FILE);
      } while (again);
    } finally { saving = null; }
  })();
  return saving;
}

const entry = (tgChat) => (map[tgChat] ||= { id: null, think: true });

/** Lấy (hoặc tạo) cuộc chat kho cho một cuộc chat Telegram. */
export async function getChat(tgChat) {
  const e = entry(tgChat);
  if (e.id) { const c = await store.get(e.id); if (c) return c; }
  const c = await store.create();
  e.id = c.id; await save();
  return c;
}

/** Bắt đầu cuộc chat mới (quên lịch sử cũ). */
export async function newChat(tgChat) {
  const e = entry(tgChat);
  const old = e.id;
  const c = await store.create();
  e.id = c.id; await save();
  if (old) store.remove(old).catch(() => {});
  return c;
}

export function getSettings(tgChat) { const { think } = entry(tgChat); return { think }; }
export async function setThinking(tgChat, on) { entry(tgChat).think = !!on; await save(); }
