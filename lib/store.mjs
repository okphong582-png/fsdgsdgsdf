// Lưu cuộc chat thành file JSON trên máy.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { CHATS, WORKSPACES, validId, dropWarm } from './sandbox.mjs';

const loaded = new Map();
const writing = new Map();
const file = (id) => path.join(CHATS, `${id}.json`);
export const newId = () => randomBytes(12).toString('hex');

export async function create(title = 'Cuộc chat mới') {
  const now = Date.now();
  const chat = { id: newId(), title, createdAt: now, updatedAt: now, messages: [], summary: null, summaryUpTo: 0, ratio: 3, cost: 0 };
  loaded.set(chat.id, chat);
  await save(chat);
  return chat;
}
export async function get(id) {
  if (!validId(id)) return null;
  if (loaded.has(id)) return loaded.get(id);
  try {
    const chat = JSON.parse(await fs.readFile(file(id), 'utf8'));
    if (!loaded.has(id)) loaded.set(id, chat);
    return loaded.get(id);
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
/** Ghi lần lượt từng cuộc chat; ghi ra file tạm rồi đổi tên để không bao giờ còn nửa file. */
export function save(chat) {
  const w = writing.get(chat.id);
  if (w) { w.again = true; return w.done; }
  const job = { again: false };
  job.done = (async () => {
    try {
      do {
        job.again = false;
        const tmp = `${file(chat.id)}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(chat));
        for (let i = 0; ; i++) {
          try { await fs.rename(tmp, file(chat.id)); break; }
          catch (e) { if (i > 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 40 * (i + 1))); }
        }
      } while (job.again);
    } finally { writing.delete(chat.id); }
  })();
  writing.set(chat.id, job);
  return job.done;
}
export async function list() {
  const names = (await fs.readdir(CHATS)).filter((n) => n.endsWith('.json'));
  const all = await Promise.all(names.map((n) => get(n.slice(0, -5)).catch(() => null)));
  return all.filter(Boolean).map(({ id, title, updatedAt, messages }) => ({ id, title, updatedAt, count: messages.length })).sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function remove(id) {
  if (!validId(id)) return;
  await writing.get(id)?.done;
  dropWarm(id);
  loaded.delete(id);
  await fs.rm(file(id), { force: true });
  await fs.rm(path.join(WORKSPACES, id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
