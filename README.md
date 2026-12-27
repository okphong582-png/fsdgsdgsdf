# Mizze — bot Telegram chat với AI

Bot Telegram trả lời bằng AI, biết **viết & chạy code trong sandbox**, **nhận/gửi file**, **hiện suy nghĩ và code đang chạy**, dùng **nhiều nguồn model miễn phí** và tự đổi nguồn khi một nguồn hết lượt. Chịu được nhiều người nhắn cùng lúc nhờ hàng đợi + giới hạn số lượt chạy song song.

## Tính năng

- 💬 Chat AI bằng tiếng Việt, nhớ ngữ cảnh từng người (mỗi người một cuộc chat + thư mục làm việc riêng).
- 🧠 **Bộ não nạp sẵn một lần** (`nao-ai.txt`): system prompt cố định, không phải nạp lại mỗi lượt.
- 🏃 **Sandbox**: chạy Python 3 (Pyodide) và JavaScript (Node) cô lập, không mạng, không cài gói.
- 💭 **Hiện suy nghĩ + code đang chạy** ngay trong Telegram (thu gọn được).
- 📎 **Nhận file** để phân tích, **gửi file** kết quả.
- 🔄 **Nhiều nguồn free**: Kilo Gateway + OVHcloud (không cần tài khoản) và OpenRouter (nếu có key), tự đổi khi nghẽn/hết lượt.
- 🧵 **Chịu tải**: hàng đợi theo từng người + giới hạn `MIZZE_CONCURRENCY` lượt chạy song song.
- 💾 **Tiết kiệm token/context**: tự nén (tóm tắt) phần chat cũ khi dài.

## Chạy nhanh trên máy

```bash
npm install
cp .env.example .env     # rồi mở .env, dán TELEGRAM_BOT_TOKEN
npm start
```

**Trên Windows:** bấm đúp `Chay-Mizze.bat` — lần đầu nó tự cài thư viện rồi chạy. Cửa sổ đó mở thì bot còn chạy; đóng lại là bot tắt. Đừng chạy hai bản cùng lúc (Telegram chỉ cho một bản nhận tin).

Token bot lấy ở [@BotFather](https://t.me/BotFather). **Không** đưa token vào code hay commit — chỉ để trong `.env` (đã bị `.gitignore` bỏ qua) hoặc GitHub Secrets.

Không cần key OpenRouter: thiếu key thì bot chỉ dùng Kilo + OVHcloud miễn phí. Có key thì thêm nguồn và tăng độ ổn định.

## Chạy 24/24

- **Render** (khuyên dùng, có gói free): có sẵn `render.yaml`. New → Blueprint → chọn repo → nhập `TELEGRAM_BOT_TOKEN`.
- **Fly.io / Railway / VPS**: có sẵn `Dockerfile`, chạy `node bot.mjs`.
- **GitHub Actions**: chỉ để **chạy thử** (xem `.github/workflows/bot.yml`). Actions tối đa 6 tiếng/lần và **không được** dùng làm dịch vụ chạy nền thường trực.

## Giới hạn thật cần biết

Các nguồn free giới hạn theo **địa chỉ IP**. Khi deploy một chỗ, mọi người dùng chung một IP, nên nếu rất đông nhắn liên tục sẽ chạm giới hạn của nguồn free (bot sẽ báo và đổi nguồn/đợi, không sập). Muốn thật sự nhiều người dùng mượt thì cần key trả phí hoặc nhiều IP.

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | — | Bắt buộc. |
| `OPENROUTER_API_KEY` | trống | Tuỳ chọn, thêm nguồn OpenRouter. |
| `MIZZE_ALLOW` | trống | Giới hạn theo ID Telegram (cách nhau dấu phẩy). Trống = ai cũng dùng. |
| `MIZZE_MODEL` | `kilo:particle-ai/particle-1:free` | Model mặc định. |
| `MIZZE_CONCURRENCY` | `10` | Số lượt chạy song song tối đa. |
| `PORT` | trống | Đặt nếu nền tảng cần cổng health-check. |

## Lệnh trong chat

`/new` cuộc mới · `/stop` dừng · `/think on|off` hiện/ẩn suy nghĩ · `/help`

## Cấu trúc

- `bot.mjs` — vòng nhận tin, lệnh, nhận/gửi file, điều phối.
- `lib/telegram.mjs` — Bot API + điều tiết nhịp.
- `lib/dispatch.mjs` — hàng đợi theo người + giới hạn song song.
- `lib/render.mjs` — hiện suy nghĩ/code/trả lời, gửi file.
- `lib/agent.mjs` · `lib/openrouter.mjs` · `lib/tools.mjs` · `lib/sandbox.mjs` — lõi AI + sandbox (dùng lại từ web chat).
- `nao-ai.txt` — bộ não (system prompt), sửa tuỳ ý.
