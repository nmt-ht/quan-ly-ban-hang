# Kiểm thử tải

Đo tốc độ các màn hình chính khi dữ liệu nhiều (khoảng 48.500 chứng từ) và nhiều người dùng cùng lúc. Chỉ chạy trên máy phát triển: lệnh `data` ghi thẳng vào bảng nên từ chối mọi database không nằm trên máy này hoặc tên không có chữ `load`.

## Chạy

Trong thư mục `backend`, với PowerShell. Thay `<mật khẩu>` và cổng PostgreSQL theo máy.

```powershell
$env:DATABASE_URL = 'postgresql://postgres:<mật khẩu>@localhost:5432/nt_load'
npx prisma migrate deploy                                   # tạo database nt_load
npm run prisma:seed
$env:DEMO_USER_PASSWORD = 'demo1234'; npm run prisma:seed:demo
node ../tools/load/load-test.mjs data                       # tạo dữ liệu, một lần cho mỗi database
npm run build; npm run start:prod                           # để API chạy ở cửa sổ này
```

Mở cửa sổ thứ hai:

```powershell
$env:LOAD_PASSWORD = 'demo1234'
node ../tools/load/load-test.mjs run --users 20 --seconds 45
```

| Tuỳ chọn | Mặc định | Ý nghĩa |
|---|---|---|
| `data --orders` | 15000 | Số đơn bán; phiếu kho, phiếu thu và bút toán sinh theo |
| `run --url` | `http://localhost:3000` | Địa chỉ API, chỉ nhận máy này |
| `run --users` | 20 | Số người dùng cùng lúc |
| `run --seconds` | 30 | Thời gian giả lập |
| `run --think` | 5 | Mỗi người mở một màn hình sau khoảng bao nhiêu giây |
| `run --single no` | `yes` | Bỏ phần đo từng màn hình với một người |

Trong lúc đo, cứ 5 giây có một phiếu thu mới, để số liệu tính sẵn phải tính lại như khi dùng thật.

## Kết quả ngày 26/12/2026

Máy phát triển, API và PostgreSQL chạy chung, 48.500 chứng từ. Một người dùng, ngay sau khi dữ liệu vừa đổi:

| Màn hình | Trước | Sau |
|---|---|---|
| Danh sách đơn bán | 2.399 ms | 690 ms |
| Tìm đơn bán | 2.731 ms | 410 ms |
| Danh sách phiếu kho | 1.242 ms | 444 ms |
| Danh sách thu chi | 826 ms | 350 ms |
| Công nợ phải thu | 7.047 ms | 656 ms |
| Thông báo | 6.980 ms | 547 ms |
| Tổng quan | 13.000–14.000 ms | 1.710 ms |
| Dự báo dòng tiền | 6.949 ms | 437 ms |

20 người dùng, mỗi người mở một màn hình khoảng 5 giây một lần, trong 45 giây: 169 lượt mở, không lỗi, một nửa xong trong 210 ms, 95% trong 1.005 ms. Tổng quan chậm nhất, 95% trong 2.124 ms.

Lần đo đầu còn lộ một lỗi thật: 20 người cùng dùng thì lập phiếu thu có lúc báo lỗi vì giao dịch chờ quá 5 giây. Lỗi này đã sửa.

Con số trên máy chủ thật phụ thuộc CPU và bộ nhớ của gói đang thuê, nên đo lại ở đó bằng một database thử trước khi hứa tốc độ với khách.
