// Điều phối việc giữa nhiều người dùng:
//  - Mỗi cuộc chat xử lý TUẦN TỰ từng tin (giữ đúng thứ tự, không chạy hai lượt một lúc cho cùng người).
//  - Toàn hệ thống chỉ chạy tối đa `concurrency` lượt cùng lúc; ai đến sau thì xếp hàng.
// Nhờ vậy 1.000 người nhắn cùng lúc chỉ tốn bộ nhớ cho hàng đợi, máy không bị quá tải.
export class Dispatcher {
  constructor({ concurrency = 10, handle }) {
    this.max = Math.max(1, concurrency);
    this.handle = handle;
    this.active = 0;
    this.waiters = [];
    this.chats = new Map(); // key -> { items: [], busy }
    this.queued = 0;
  }

  stats() { return { active: this.active, waiting: this.waiters.length, chats: this.chats.size, queued: this.queued }; }

  // Xếp một việc cho một cuộc chat. Trả về vị trí ước lượng trong hàng (0 = chạy gần như ngay).
  submit(key, job) {
    key = String(key);
    let q = this.chats.get(key);
    if (!q) { q = { items: [], busy: false }; this.chats.set(key, q); }
    q.items.push(job);
    this.queued++;
    const position = this.active + this.waiters.length;
    this.pump(key);
    return { position, pending: q.items.length };
  }

  async pump(key) {
    const q = this.chats.get(key);
    if (!q || q.busy) return;
    q.busy = true;
    try {
      while (q.items.length) {
        const job = q.items.shift();
        this.queued--;
        await this.acquire();
        try { await this.handle(key, job); }
        catch (e) { console.error('Lỗi xử lý việc:', e); }
        finally { this.release(); }
      }
    } finally {
      q.busy = false;
      if (!q.items.length) this.chats.delete(key);
    }
  }

  acquire() {
    if (this.active < this.max) { this.active++; return Promise.resolve(); }
    return new Promise((r) => this.waiters.push(r));
  }
  release() {
    const next = this.waiters.shift();
    if (next) next(); // chuyển khe cho người đang đợi (active giữ nguyên)
    else this.active--;
  }
}
