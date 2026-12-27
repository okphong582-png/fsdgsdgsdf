// "Bộ não AI": system prompt nền cho mọi cuộc chat, NẠP SẴN MỘT LẦN lúc khởi động.
// Nhờ nạp sẵn vào bộ nhớ, nó không phải đọc lại mỗi lượt; nhưng vì model cần chỉ dẫn này
// ở mỗi lần gọi, nội dung vẫn đi kèm trong system prompt mỗi request (đó là cách duy nhất model "nhớ").
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './sandbox.mjs';

const FILE = process.env.MIZZE_BRAIN ? path.resolve(process.env.MIZZE_BRAIN) : path.join(ROOT, 'nao-ai.txt');

// Dùng khi chưa có file nao-ai.txt. Một system prompt bình thường, không gỡ rào an toàn.
const DEFAULT = `Bạn là Mizze, một trợ lý AI thân thiện trong Telegram.
Trả lời bằng tiếng Việt, tự nhiên, ngắn gọn, dễ đọc trên điện thoại.
Khi cần làm web, script hay xử lý dữ liệu thì tự viết file và chạy thử trong sandbox rồi báo kết quả.
Giữ an toàn: không giúp tạo mã độc nhắm vào người/hệ thống thật, không nội dung người lớn hay nguy hại.`;

let text = DEFAULT;
try {
  const f = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n').trim();
  if (f) text = f;
} catch (e) {
  if (e.code !== 'ENOENT') console.error('Không đọc được nao-ai.txt, dùng bộ não mặc định:', e.message);
}

const brain = { on: !!text.trim(), text };
export const get = () => brain;
