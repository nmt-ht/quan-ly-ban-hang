# Ninh Trang ERP

Phần mềm quản lý bán hàng, kho, sản xuất, giao hàng, công nợ và thu chi cho một doanh nghiệp sản xuất và kinh doanh khung tranh, kính, nhôm. Giao diện tiếng Việt, chạy trên trình duyệt, dữ liệu nằm trên máy chủ (PostgreSQL); mỗi người dùng chỉ thấy và làm được những gì chức vụ của họ cho phép.

- **Frontend:** Angular 22 (`frontend/`)
- **Backend:** NestJS 12 + Prisma 7 + PostgreSQL (`backend/`)
- **Triển khai:** một web service trên Render phục vụ cả giao diện lẫn `/api`, cơ sở dữ liệu trên Neon (`render.yaml`)
- **Tài liệu từng màn hình:** `docs/atlas/` (bắt đầu từ [`ATL-00_Workflow-he-thong.docx`](docs/atlas/ATL-00_Workflow-he-thong.docx))
- **Hệ thống thiết kế giao diện:** [`design.md`](design.md)

## Mục lục

1. [Quy trình nghiệp vụ chính](#quy-trình-nghiệp-vụ-chính)
2. [Các phân hệ](#các-phân-hệ)
3. [Chạy trên máy](#chạy-trên-máy)
4. [Quy trình làm việc với mã nguồn](#quy-trình-làm-việc-với-mã-nguồn)
5. [Triển khai](#triển-khai-render--neon)
6. [Nhiều doanh nghiệp](#nhiều-doanh-nghiệp)
7. [Vận hành](#vận-hành) và [Xử lý sự cố trên môi trường chính thức](#xử-lý-sự-cố-trên-môi-trường-chính-thức)
8. [Quy ước bắt buộc khi sửa mã](#quy-ước-bắt-buộc-khi-sửa-mã)
9. [Ghi chú kỹ thuật theo phân hệ](#ghi-chú-kỹ-thuật-theo-phân-hệ)
10. [Kế toán (TT133)](#kế-toán-tt133)
11. [Chưa làm](#chưa-làm)

## Quy trình nghiệp vụ chính

Mọi chứng từ đi theo một chiều: **lập → duyệt / thực hiện → ghi kho → ghi công nợ → thu / chi tiền**. Không chứng từ nào bị xoá: sai thì huỷ (phiếu vẫn còn, đánh dấu huỷ) và lập lại, nên lịch sử và Nhật ký hoạt động luôn đầy đủ.

```mermaid
flowchart LR
  KHO[(Tồn kho + giá vốn bình quân)]
  subgraph Ban["Bán hàng"]
    BG[Báo giá BG] --> DH[Đơn hàng bán DH]
    DH -->|thành phẩm| LSX[Lệnh sản xuất LSX]
    LSX -->|xuất vật tư / nhập thành phẩm| KHO
    DH -->|giao tại kho| PX[Phiếu xuất kho]
    DH -->|xếp lên xe| CH[Chuyến giao hàng CH]
    CH -->|chốt giao từng đơn| PX
  end
  subgraph Mua["Mua hàng"]
    DN[Đơn nhập hàng DN] -->|gửi NCC, nhận hàng| PN[Phiếu nhập kho]
    DN -->|trả lại hàng mua TLM| PXT[Phiếu xuất trả NCC]
  end
  PX --> KHO
  PN --> KHO
  PXT --> KHO
  PX -->|mỗi đợt khách nhận = 1 khoản| CNT[Công nợ phải thu]
  PN -->|mỗi lần nhận = 1 khoản| CNP[Công nợ phải trả]
  CNT -->|phiếu thu PT, nhắc nợ, VietQR| QUY[(Quỹ tiền mặt / ngân hàng)]
  CNP -->|phiếu chi PC| QUY
```

**Bán hàng.** Sale lập báo giá (`BG…`) theo bảng giá của khách và khuyến mãi đang chạy, rồi chuyển báo giá thành đơn hàng bán (`DH…`). Lập đơn **chưa** trừ kho và **chưa** ghi công nợ. Dòng thành phẩm cần làm thì lập lệnh sản xuất (`LSX…`): bắt đầu = xuất vật tư theo định mức, nghiệm thu = nhập thành phẩm vào kho. Giao hàng có hai cách: giao tại kho (phiếu xuất ngay) hoặc xếp đơn lên chuyến xe (`CH…`), xuất kho một lượt, tài xế chốt số khách thực nhận, hàng khách không nhận được nhập lại khi xe về. Mỗi đợt khách nhận hàng ghi **một khoản công nợ phải thu** với hạn thanh toán riêng; "Thu tiền ngay" thì tự lập phiếu thu. Khách trả hàng thì lập phiếu trả hàng (`TH…`): hàng về kho, công nợ giảm.

**Mua hàng.** Đơn nhập hàng (`DN…`) đi Nháp → Gửi NCC → Nhận một phần / Nhận đủ → Hoàn tất. Mỗi lần nhận hàng ghi phiếu nhập kho theo giá mua và **một khoản công nợ phải trả**. Hàng nhận sai hoặc lỗi thì "Trả lại hàng mua" (`TLM…`): xuất kho theo giá mua, công nợ phải trả giảm. Tồn kho xuống dưới tối thiểu thì Tồn kho gợi ý đơn nhập theo từng nhà cung cấp.

**Kho.** Mọi thay đổi tồn đều là phiếu kho: nhập, xuất, chuyển kho, kiểm kê (nhập số đếm thực, hệ thống tự tính chênh lệch). Giá vốn là bình quân gia quyền di động, chốt trên từng dòng phiếu xuất, nên lãi gộp của đơn không đổi khi giá nhập về sau thay đổi.

**Công nợ và tiền.** Phiếu thu / phiếu chi gắn với khách hoặc nhà cung cấp đối trừ công nợ: chọn tay đúng chứng từ, phần còn lại tự trả khoản đến hạn sớm nhất. Tuổi nợ, nhắc nợ (Zalo, SMS, gọi, email) và thông báo công nợ có mã VietQR giúp thu tiền. Số dư quỹ không lưu sẵn mà tính từ số dư đầu kỳ và các phiếu chưa huỷ; phiếu chi không được vượt tồn quỹ.

**Khoá sổ.** Cuối kỳ, kế toán khoá sổ đến một ngày ở Thiết lập › Thông tin công ty: mọi chứng từ có ngày từ đó trở về trước không lập thêm và không huỷ được, nên số liệu kỳ đã báo cáo giữ nguyên.

## Các phân hệ

| Phân hệ | Màn hình (đường dẫn) | Làm được gì |
|---|---|---|
| Tổng quan | `/tong-quan` | Doanh thu kỳ so với kỳ trước, 12 tháng gần nhất, tồn kho an toàn, việc cần xử lý, tình hình từng mảng |
| Báo cáo | `/bao-cao` | Doanh thu, lãi gộp, bán dưới giá vốn, hiệu quả khuyến mãi, chiết khấu, khách ngừng mua, kho, mua hàng, công nợ, dòng tiền, sản xuất, giao hàng |
| Hàng hoá | `/hang-hoa` | Vật tư, thành phẩm, dịch vụ; đơn vị quy đổi, giá bán theo loại khách, định mức, nhập Excel |
| Kho | `/kho/ton-kho`, `/kho/phieu`, `/kho/lap-rap` | Tồn theo kho, gợi ý đơn nhập, phiếu nhập / xuất / chuyển / kiểm kê, lắp ráp và tháo dỡ hàng |
| Sản xuất | `/san-xuat`, `/san-xuat/cong-doan`, `/san-xuat/quy-trinh` | Lệnh sản xuất từ đơn bán: xuất vật tư, công đoạn, sản lượng từng người, nghiệm thu, giá thành |
| Mua hàng | `/nha-cung-cap`, `/mua-hang`, `/hop-dong/mua`, `/cong-no/nha-cung-cap` | Nhà cung cấp và danh mục hàng của họ, đơn nhập, nhận hàng, trả lại hàng mua, hợp đồng mua, công nợ phải trả |
| Bán hàng | `/khach-hang`, `/bao-gia`, `/hop-dong/ban`, `/don-hang`, `/bang-gia`, `/khuyen-mai` | Khách hàng (hạn mức công nợ, bảng giá riêng), báo giá, hợp đồng bán, đơn hàng bán (trong nước / xuất khẩu, ngoại tệ), trả hàng, giảm giá hàng bán, khuyến mãi |
| Hoá đơn bán ra | `/hoa-don-ban` | Danh sách đợt giao cần lập hoá đơn, xuất Excel để lập trên cổng nhà cung cấp, ghi nhận số hoá đơn (nhập tay hoặc nhập danh sách từ cổng), gỡ ghi nhận. Phần mềm **không tự phát hành** hoá đơn có giá trị pháp lý |
| Giao hàng | `/giao-hang`, `/xe` | Chuyến giao hàng, chốt giao, chi phí chuyến, danh mục xe |
| Công nợ | `/cong-no/khach-hang`, `/cong-no/tuoi-no`, `/cong-no/nhac-no` | Sổ chi tiết công nợ, tuổi nợ, nhắc nợ, thông báo công nợ có VietQR |
| Thu chi | `/thu-chi`, `/thu-chi/chuyen-tien`, `/thu-chi/kiem-ke-quy`, `/thu-chi/doi-chieu-ngan-hang` | Phiếu thu, phiếu chi, tài khoản tiền (mã VietQR), loại thu chi; chuyển tiền nội bộ, kiểm kê quỹ, đối chiếu sao kê ngân hàng |
| Mua hàng (bổ sung) | `/hoa-don-mua` | Hoá đơn NCC trên từng lần nhận hàng; hoá đơn mua hàng / dịch vụ không qua kho |
| Kế toán | `/ke-toan/...` | Sổ cái TT133, sổ sách, thuế GTGT, báo cáo tài chính, lưu chuyển tiền tệ, tài sản cố định, công cụ dụng cụ, giá thành, tiền lương — xem [Kế toán](#kế-toán-tt133) |
| Sơ đồ phân hệ | `/so-do/:phan-he` | Bấm tên một phân hệ ở menu trái để xem sơ đồ các màn hình của phân hệ đó nối với nhau thế nào (Kho, Mua hàng, Bán hàng, Quỹ và ngân hàng, Kế toán) |
| Thiết lập | `/thiet-lap/...` | Thông tin doanh nghiệp và khoá sổ, kho, nhóm hàng, thẻ, người dùng, chức vụ và phân quyền, màu hiển thị, email gửi đi, nhật ký truy cập |

Các chức vụ có sẵn: **CEO** (toàn quyền), **Quản lý**, **Kế toán**, **Sale**, **Thủ kho**, **Nhân viên giao hàng**, **Nhân viên xưởng**. Quyền chỉnh được ở Thiết lập › Chức vụ & phân quyền; máy chủ kiểm quyền trên mọi lệnh gọi, giao diện chỉ ẩn những gì không được dùng.

Tiện ích chung: tìm nhanh và tạo nhanh (Ctrl K), ba mật độ hiển thị (Gọn / Vừa / Rộng), giao diện sáng / tối, in A4 / A5 / giấy nhiệt K80, xuất Excel ở các danh sách, Nhật ký của từng chứng từ.

## Chạy trên máy

**Cần có:** Node.js ≥ 24.15 (npm 11) và một PostgreSQL. Không có Docker vẫn chạy được: `npx prisma dev` dựng sẵn một PostgreSQL cục bộ.

**1. Backend** (cổng 3000):

```bash
cd backend
cp .env.example .env            # sửa DATABASE_URL, JWT_SECRET, SEED_ADMIN_PASSWORD
npm install
npx prisma dev --name ninhtrang --detach   # tuỳ chọn: PostgreSQL cục bộ; chép URL TCP (cổng 51214) vào DATABASE_URL
npm run prisma:migrate          # tạo bảng
npm run prisma:seed             # chức vụ, quyền, tài khoản admin
DEMO_USER_PASSWORD=demo1234 npm run prisma:seed:demo   # tuỳ chọn: dữ liệu demo
npm run start:dev               # http://localhost:3000/api
```

**2. Frontend** (cổng 4200, `/api` được chuyển sang cổng 3000 qua `proxy.conf.json`):

```bash
cd frontend
npm install
npm start                       # http://localhost:4200 (hoặc cổng trong biến PORT)
```

**Tài khoản:** `admin@ninhtrang.local` (CEO), mật khẩu là `SEED_ADMIN_PASSWORD` trong `.env` (mặc định `ChangeMe123!` chỉ dùng trên máy; trên máy chủ `prisma/bootstrap.ts` từ chối mật khẩu này). Khi đã nạp dữ liệu demo, có thêm `quan.ly@`, `ke.toan@`, `sale1@`, `thu.kho@`, `tai.xe@ninhtrang.local` với mật khẩu `DEMO_USER_PASSWORD`. Tài khoản do quản trị cấp phải đổi mật khẩu ở lần đăng nhập đầu.

## Quy trình làm việc với mã nguồn

Nhánh chính là `master`. Mỗi lần đẩy lên `master` hoặc mở pull request, GitHub Actions chạy [`ci.yml`](.github/workflows/ci.yml); Render deploy lại từ `master` (nên bật Render › Auto-Deploy › "After CI checks pass" để chỉ deploy khi CI xanh).

```mermaid
flowchart LR
  A[Sửa mã] --> B[Kiểm tra trên máy]
  B --> C[Commit lên master]
  C --> D[GitHub Actions: CI]
  D -->|xanh| E[Render build và deploy]
  E --> F["Mỗi lần khởi động: prisma migrate deploy, seed nếu DB trống"]
```

**Trước khi commit, chạy đúng những gì CI và Render sẽ chạy:**

```bash
# backend
cd backend
npm run lint
npm test                 # unit
npm run test:e2e         # cần DB đã seed + seed demo; các bộ test tự dọn dữ liệu của mình
npm run build

# frontend
cd frontend
npm test -- --watch=false
npx ng build             # cấu hình production: kiểm cả ngân sách dung lượng như trên Render
```

Lưu ý: `ng build --configuration development` **không** kiểm ngân sách dung lượng. Một file style component quá 16 kB làm build trên Render thất bại; khi đó tách file thành nhiều `styleUrls` thay vì nâng ngân sách.

**CI làm gì** (`.github/workflows/ci.yml`):

| Job | Các bước |
|---|---|
| `backend` | PostgreSQL 17 thật → `npm ci` → `prisma generate` → `prisma migrate deploy` → seed + seed demo → lint → unit → e2e → build |
| `frontend` | `npm ci` → unit → `npm run build` (production) |

**Thay đổi cơ sở dữ liệu:** sửa `backend/prisma/schema.prisma`, tạo migration mới trong `backend/prisma/migrations/` (đặt tên theo ngày và nội dung), chạy `npm run prisma:migrate` trên máy. Render tự chạy `prisma migrate deploy` khi khởi động, nên migration lên cùng commit. Quyền mới phải thêm vào cả `backend/prisma/seed.ts`, `frontend/src/app/core/data/permission-catalog.ts` và một migration cấp quyền cho các chức vụ đang có.

**Phiên bản:** `frontend/package.json › version` hiện dưới tên ở thanh bên. Tăng bằng `npm version patch --no-git-tag-version` (sửa lỗi), `minor` (tính năng mới) hoặc `major` trong `frontend/`.

## Triển khai (Render + Neon)

Một web service trên Render build giao diện Angular rồi phục vụ nó từ API NestJS (`backend/src/main.ts` trả `frontend/dist/frontend/browser` và `index.html` cho các đường dẫn của giao diện), nên giao diện và `/api` dùng chung một địa chỉ. Cơ sở dữ liệu là PostgreSQL miễn phí trên Neon.

1. **Neon:** tạo project (vùng Singapore), chép chuỗi kết nối **trực tiếp** (`…neon.tech/neondb?sslmode=require`).
2. **Render:** New › Blueprint › chọn repository này (đọc `render.yaml`), rồi điền các biến môi trường dưới đây.
3. **Mỗi lần khởi động** chạy `npm run start:render`: `prisma migrate deploy`, rồi `prisma/bootstrap.ts` seed nếu DB chưa có người dùng nào, rồi `prisma/migrate-tenants.ts` (chỉ khi bật [nhiều doanh nghiệp](#nhiều-doanh-nghiệp)), rồi chạy app với `NODE_ENV=production`.

| Biến | Bắt buộc | Ý nghĩa |
|---|---|---|
| `DATABASE_URL` | có | Chuỗi kết nối trực tiếp của Neon |
| `JWT_SECRET` | có | Render tự sinh; app từ chối khởi động nếu thiếu |
| `SEED_ADMIN_PASSWORD` | có | Mật khẩu `admin@ninhtrang.local` khi DB còn trống (≥ 10 ký tự) |
| `SEED_DEMO` | không | `true` để nạp dữ liệu demo lần đầu; `false` cho DB dùng thật |
| `DEMO_USER_PASSWORD` | khi `SEED_DEMO=true` | Mật khẩu các tài khoản demo (≥ 8 ký tự) |
| `SENTRY_DSN`, `SENTRY_FRONTEND_DSN` | không | Báo lỗi máy chủ / trình duyệt; bỏ trống là tắt |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL` | không | Ảnh hàng hoá và logo trên Cloudflare R2; thiếu một biến là tắt (ảnh vẫn lưu trong DB). Xem mục Ảnh hàng hoá trên R2 |
| `LOGIN_LIMIT_IP`, `LOGIN_LIMIT_ACCOUNT` | không | Giới hạn số lần thử đăng nhập |
| `REMINDER_POLL_MS` | không | Bao lâu kiểm tra lịch nhắc nợ tự động một lần (mặc định 5 phút) |

Gói miễn phí của Render ngủ sau 15 phút không có truy cập; lần truy cập đầu tiên sau đó chờ khoảng một phút.

## Nhiều doanh nghiệp

Một bản triển khai phục vụ được nhiều doanh nghiệp, **mỗi doanh nghiệp một cơ sở dữ liệu riêng** trên cùng máy chủ Neon. Chỉ chủ nền tảng tạo và quản lý doanh nghiệp, ở trang `/quan-tri-nen-tang`. Không đặt `PLATFORM_DATABASE_URL` thì app vẫn là bản một doanh nghiệp như trước.

```mermaid
flowchart LR
  U[Người dùng] -->|Mã doanh nghiệp + email + mật khẩu| API[/api, header X-Tenant/]
  API --> M{TenantMiddleware}
  M -->|ninhtrang| DB1[(DATABASE_URL)]
  M -->|hoa-mai| DB2[(nt_hoa_mai)]
  O[Chủ nền tảng] -->|mật khẩu + mã TOTP| P[/api/platform/]
  P --> PDB[(platform: danh sách doanh nghiệp, nhật ký)]
```

**Bật lên** (thêm biến trên Render rồi deploy lại):

| Biến | Ý nghĩa |
|---|---|
| `PLATFORM_DATABASE_URL` | Chuỗi kết nối **trực tiếp** tới database quản lý, cùng máy chủ Neon, ví dụ đổi `/neondb` thành `/platform`. Chưa có thì app tự tạo. Người dùng của chuỗi này cần quyền tạo database (vai trò mặc định của Neon có quyền này). |
| `PLATFORM_SECRET` | Chuỗi ngẫu nhiên từ 32 ký tự: ký phiên quản trị nền tảng và mã hoá chuỗi kết nối của từng doanh nghiệp. Đổi giá trị này là mất khả năng đọc các chuỗi kết nối đã lưu. |
| `PLATFORM_OWNER_EMAIL`, `PLATFORM_OWNER_PASSWORD` | Tài khoản chủ nền tảng (mật khẩu từ 12 ký tự). Không lưu trong database nào. |
| `DEFAULT_TENANT_CODE` | Mã của doanh nghiệp đang dùng `DATABASE_URL`, mặc định `ninhtrang`. |
| `PLATFORM_TOTP_RESET` | `true` một lần để xoá mã xác thực khi mất điện thoại; đăng ký lại xong thì bỏ biến này. |
| `TENANT_POOL_MAX` | Số kết nối tối đa mỗi doanh nghiệp, mặc định 3. |

**Lần khởi động đầu** ở chế độ này, doanh nghiệp đang dùng `DATABASE_URL` được ghi thành doanh nghiệp đầu tiên (mã `ninhtrang`): dữ liệu không đổi, người dùng chỉ cần nhập thêm mã doanh nghiệp một lần (trình duyệt nhớ cho lần sau). Phiên đăng nhập cũ hết hiệu lực, mọi người đăng nhập lại.

**Quản trị nền tảng** (`/quan-tri-nen-tang`):

1. Đăng nhập bằng email + mật khẩu chủ nền tảng. Lần đầu trang hiện mã QR: quét bằng Google Authenticator / Microsoft Authenticator / 1Password rồi nhập mã 6 số. Từ đó mỗi lần đăng nhập cần mã 6 số; mã đã dùng không dùng lại được.
2. **Thêm doanh nghiệp:** tên, mã (người dùng nhập khi đăng nhập, không đổi được), email quản trị. App tạo database `nt_<mã>`, chạy migration, nạp danh mục ban đầu (quyền, chức vụ, danh mục thu chi, một "Kho chính", quỹ tiền mặt và ngân hàng) và tài khoản quản trị chức vụ CEO. Mật khẩu tạm hiện **một lần** kèm đường dẫn `…/login?dn=<mã>`; người quản trị phải đổi mật khẩu ở lần đăng nhập đầu. Có thể chọn nạp dữ liệu mẫu (cho doanh nghiệp dùng thử) hoặc dùng một database có sẵn (dán chuỗi kết nối, được mã hoá khi lưu).
3. **Tạm ngưng / Mở lại:** tạm ngưng chặn ngay mọi đăng nhập và thao tác của doanh nghiệp đó, dữ liệu giữ nguyên. Không có nút xoá doanh nghiệp: xoá database là việc làm tay trên Neon.
4. **Cấp lại mật khẩu** cho tài khoản quản trị (hoặc email khác) của doanh nghiệp: mật khẩu tạm mới, các phiên cũ kết thúc, ghi vào Nhật ký hoạt động của doanh nghiệp đó với người thực hiện "Quản trị nền tảng".
5. **Cập nhật cấu trúc dữ liệu:** mỗi lần khởi động, `prisma/migrate-tenants.ts` chạy migration cho mọi doanh nghiệp; doanh nghiệp nào lỗi hiện trên trang kèm lỗi, bấm cập nhật lại sau khi sửa.
6. **Mức sử dụng:** mỗi dòng doanh nghiệp hiện dung lượng database, số người dùng đang hoạt động và lần đăng nhập gần nhất; đầu trang có tổng dung lượng (gói Neon miễn phí dùng chung một hạn mức cho cả project). Số liệu đọc từ database của từng doanh nghiệp khi mở trang (`GET /api/platform/tenants/:code/stats`), nên một database chậm chỉ làm chậm dòng của nó.
7. **Xuất dữ liệu** (menu Khác): tải file `pg_dump` định dạng custom của một doanh nghiệp (khi khách ngừng dùng, hoặc trao dữ liệu), khôi phục bằng `pg_restore`. Cần chương trình `pg_dump` trên máy chủ (đặt `PG_DUMP_PATH` nếu không nằm trong PATH). Render không có sẵn `pg_dump`: lúc đó trang chỉ đường sang workflow Backup DB, chạy tay với ô `only` = mã doanh nghiệp, file ra mã hoá như các bản sao lưu khác ([`tools/backup/README.md`](tools/backup/README.md)). Mỗi lần xuất ghi vào nhật ký nền tảng.
8. **Nhật ký nền tảng:** mọi lần đăng nhập (cả thất bại) và mọi thao tác trên doanh nghiệp, chỉ ghi thêm, không sửa xoá được.

**Cách ly:** mỗi yêu cầu chạy với database của doanh nghiệp ghi trong header `X-Tenant`; token đăng nhập mang mã doanh nghiệp (`tid`) và bị từ chối nếu dùng cho doanh nghiệp khác; phiên quản trị nền tảng ký bằng khoá riêng nên không vào được API doanh nghiệp, và ngược lại. Mã nguồn: [`backend/src/platform`](backend/src/platform), test: [`backend/test/platform.e2e-spec.ts`](backend/test/platform.e2e-spec.ts) (cần Postgres cho phép tạo database; với `prisma dev` file này tự bỏ qua).

## Vận hành

- **Sao lưu:** [`backup-db.yml`](.github/workflows/backup-db.yml) chạy mỗi ngày lúc 03:17 (giờ Việt Nam): `pg_dump` Neon → khôi phục thử vào DB tạm → mã hoá AES-256 → lưu 30 ngày. Cần secret `BACKUP_DATABASE_URL` và `BACKUP_PASSPHRASE` (repo công khai nên bản sao lưu bắt buộc mã hoá). Ở chế độ nhiều doanh nghiệp, thêm `PLATFORM_DATABASE_URL` và `PLATFORM_SECRET` thì workflow sao lưu cả database nền tảng và database của từng doanh nghiệp đang hoạt động hoặc tạm khoá. Cách khôi phục: [`tools/backup/README.md`](tools/backup/README.md). Sau khi đặt secret, bấm chạy tay một lần (Actions › Backup DB › Run workflow) và xem có file `ninhtrang-db-backup`: chưa có lần chạy xanh nào thì coi như chưa có bản sao lưu.
- **Báo lỗi cho người dùng:** mỗi lỗi được phân loại để người dùng biết việc của mình. Lỗi nhập liệu / nghiệp vụ hiện đúng câu của máy chủ (nói rõ ô hoặc quy tắc nào); thiếu quyền thì bảo nhờ quản trị viên; mất mạng thì bảo kiểm tra mạng; **lỗi hệ thống** (5xx, lỗi màn hình không ai bắt) thì nói không phải do người dùng nhập sai, bảo **báo bộ phận IT kiểm tra** kèm **mã lỗi** và thời điểm. Mã lỗi là `X-Request-Id` của yêu cầu (có trong log máy chủ và Sentry), hoặc `LOI-…` với lỗi chưa tới máy chủ. Máy chủ trả mọi lỗi dạng `{ statusCode, message, error }`, lỗi bất ngờ là 500 kèm `requestId`, không lộ chi tiết kỹ thuật. Mã: `backend/src/common/all-exceptions.filter.ts`, `frontend/src/app/core/api/api.service.ts` (`describeHttpError`), `core/services/error-notice.service.ts`, `layout/error-banner`.
- **Thêm nhanh khách hàng / nhà cung cấp khi đang lên chứng từ:** ở ô chọn khách hàng (đơn bán, báo giá, phiếu thu) và nhà cung cấp (đơn mua, hoá đơn mua, phiếu chi) có hàng **"+ Thêm … mới"** (cần quyền `customer.create` / `supplier.create`); chữ đang gõ thành tên mới. Hộp thoại nhỏ chỉ hỏi tên, điện thoại, loại khách, mã số thuế, số ngày nợ, địa chỉ; lưu xong chứng từ chọn luôn bản ghi vừa tạo. Quy tắc như màn hình đầy đủ: trùng tên / số điện thoại chỉ cảnh báo, trùng MST nhà cung cấp thì chặn. Mã: `frontend/src/app/shared/quick-create`, `shared/search-select`.
- **Kiểm tra sống:** `GET /api/health` trả 200 khi app và DB đều trả lời, 503 khi không. Render dùng làm health check; có thể trỏ UptimeRobot vào đây.
- **Truy vết:** mỗi phản hồi có `X-Request-Id`; cùng mã đó nằm trong Nhật ký hoạt động và log lỗi.
- **Bảo mật:** header bảo mật và CSP (helmet), giới hạn thử mật khẩu, máy chủ chặn mọi lệnh gọi khi người dùng còn phải đổi mật khẩu, giá nhập và giá vốn chỉ trả cho chức vụ được xem.

## Xử lý sự cố trên môi trường chính thức

Dành cho nhân viên kỹ thuật. Mục tiêu: từ một câu "hệ thống báo lỗi" đến nguyên nhân và bản sửa, mà **không đoán và không sửa tay trên cơ sở dữ liệu chính thức**.

```mermaid
flowchart TD
  A[Người dùng báo lỗi] --> B{Màn hình hiện gì?}
  B -->|Một câu nói rõ ô hoặc quy tắc| C[Không phải lỗi phần mềm: hướng dẫn người dùng, xem bảng phân loại]
  B -->|Lỗi hệ thống + mã lỗi + giờ| D[Lấy mã lỗi]
  D --> E[Tìm mã lỗi trong log Render và Sentry]
  E --> F[Biết đường dẫn, người dùng, dòng lỗi, phiên bản mã]
  F --> G[Dựng lại trên máy bằng đúng phiên bản và bản sao dữ liệu]
  G --> H[Viết test hỏng, sửa, chạy đủ kiểm tra]
  H --> I[Đẩy lên master: CI xanh rồi Render tự deploy]
  I --> J{Sau deploy còn lỗi?}
  J -->|Có| K[Render, Deploys, Rollback về bản trước]
  J -->|Không| L[Báo lại người dùng, ghi nguyên nhân]
```

### 1. Lấy thông tin từ người dùng

Khi có lỗi hệ thống, màn hình hiện thanh đỏ ở đáy: **"Lỗi hệ thống"** hoặc **"Không tải được trang"**, kèm **mã lỗi** (có nút sao chép) và **giờ**. Xin người dùng:

- mã lỗi (chuỗi dạng UUID, hoặc `LOI-…` nếu lỗi chưa tới máy chủ);
- giờ xảy ra, tên màn hình, việc họ đang làm (bấm nút nào), tài khoản của họ, và doanh nghiệp (nếu bật nhiều doanh nghiệp);
- ảnh chụp màn hình thanh lỗi.

Không có mã lỗi (người dùng chỉ nói "bị lỗi") thì xem **Hệ thống › Nhật ký truy cập** theo tên người dùng và giờ để biết họ vừa làm gì.

### 2. Tìm lỗi

| Việc | Ở đâu | Cách tìm |
|---|---|---|
| Lỗi máy chủ (mã UUID) | **Render › ninh-trang-erp › Logs** | Tìm đúng mã lỗi. Dòng log có dạng `[mã lỗi] POST /api/… : thông báo`, bên dưới là stack trace. Cho biết **đường dẫn, phương thức và dòng mã** gây lỗi |
| Lỗi máy chủ, khi đã bật Sentry | **Sentry** (đặt `SENTRY_DSN`) | Tìm thẻ `request_id` bằng mã lỗi. Bản ghi có **release = 7 ký tự đầu của commit** đang chạy (`RENDER_GIT_COMMIT`), id người dùng và đường dẫn |
| Lỗi trình duyệt (`LOI-…`) | **Sentry** (đặt `SENTRY_FRONTEND_DSN`) | Tìm mã `LOI-…`; có trình duyệt, màn hình và stack. Chưa có Sentry thì nhờ người dùng mở Console (F12) chụp lại |
| Người dùng đã làm gì | **Hệ thống › Nhật ký truy cập** | Lọc theo người, giờ, chứng từ. Dòng nhật ký của thao tác ghi cũng mang mã yêu cầu |
| Máy chủ còn sống không | `GET /api/health` | 200 = app và cơ sở dữ liệu cùng trả lời, 503 = một trong hai không trả lời |
| Cơ sở dữ liệu | **Neon console** | Trạng thái project, dung lượng (gói miễn phí có giới hạn), kết nối |
| Phiên bản đang chạy | Số phiên bản ở thanh bên của app và **Render › Events** | Biết commit nào đang chạy, deploy lúc nào, deploy có thất bại không |

Lỗi 4xx (nhập sai, thiếu quyền, kỳ đã khoá sổ…) **không vào log lỗi và Sentry**: máy chủ coi đó là việc của người dùng. Muốn biết thì xem câu chữ trên màn hình người dùng và Nhật ký truy cập.

### 3. Phân loại nhanh

| Thấy gì | Nghĩa là | Việc làm |
|---|---|---|
| Một câu tiếng Việt nêu ô hoặc quy tắc (ví dụ "Dòng 2: còn phải giao 3…") | Lỗi nghiệp vụ, phần mềm đang chặn đúng | Hướng dẫn người dùng; không phải lỗi mã |
| "Dữ liệu bị trùng (…)" | Trùng khoá duy nhất (mã, số hoá đơn, MST…) | Xem trường trong ngoặc; thường do nhập trùng |
| "Dữ liệu đang được chứng từ khác dùng…" | Xoá hoặc đổi thứ đang được tham chiếu | Đúng quy tắc: chỉ ngừng dùng hoặc huỷ chứng từ, không xoá |
| Thiếu quyền (403) | Chức vụ chưa được cấp | Cấp ở Thiết lập › Vai trò và quyền hạn nếu hợp lý |
| Báo kỳ đã khoá sổ | Ngày chứng từ nằm trong kỳ đã khoá | Kế toán trưởng quyết định mở khoá sổ; không tự mở |
| "Không kết nối được máy chủ" ngay sau khi mở | Gói miễn phí của Render ngủ sau 15 phút | Chờ khoảng một phút rồi thử lại; lâu hơn thì xem Render › Events |
| 503 ở `/api/health` | App hoặc Neon không trả lời | Xem Render Logs lúc khởi động và Neon console |
| "Lỗi hệ thống" kèm mã lỗi | Lỗi của phần mềm hoặc hạ tầng | Làm theo các bước bên dưới |
| Trang quản trị nền tảng báo một doanh nghiệp lỗi cấu trúc dữ liệu | Migration lỗi trên database của doanh nghiệp đó | Đọc lỗi hiện trên trang, sửa rồi bấm cập nhật lại |
| App không khởi động, log nói thiếu `JWT_SECRET`, `DATABASE_URL`… | Thiếu hoặc sai biến môi trường | Kiểm tra Render › Environment (bảng ở mục Triển khai) |

### 4. Dựng lại và sửa

1. Lấy đúng commit: Sentry cho 7 ký tự đầu (release), hoặc Render › Events. Chạy `git checkout <commit>`.
2. Dựng dữ liệu giống: nạp bản sao lưu mới nhất (cách khôi phục ở [`tools/backup/README.md`](tools/backup/README.md)) vào một PostgreSQL trên máy. **Không** trỏ máy của bạn vào cơ sở dữ liệu chính thức, và không chạy migration từ máy lên đó: migration tự chạy khi Render khởi động.
3. Gọi lại đúng yêu cầu (đường dẫn, dữ liệu) cho tới khi tái hiện được. Viết **một test hỏng** cho lỗi này (unit cạnh file quy tắc, hoặc e2e trong `backend/test/`).
4. Sửa, rồi chạy đủ bộ kiểm tra ở mục [Quy trình làm việc với mã nguồn](#quy-trình-làm-việc-với-mã-nguồn): lint, unit, e2e và build ở backend; unit và `npx ng build` ở frontend.
5. Đẩy lên `master`. CI xanh thì Render build và deploy. Sau deploy, thử lại đúng thao tác của người dùng, rồi theo dõi Sentry vài giờ.
6. Bản mới còn lỗi nặng thì **Render › Deploys › Rollback** về bản trước. Lưu ý migration chỉ đi tới: bản trước phải chạy được với cơ sở dữ liệu mới, nên mỗi migration phải **tương thích ngược** (thêm cột có giá trị mặc định; không đổi tên hay xoá cột trong cùng một lần deploy).

### 5. Dữ liệu sai thì sửa thế nào

- Chứng từ sai: **huỷ rồi lập lại**. Phần mềm không xoá chứng từ để giữ lịch sử và số liệu kế toán; đừng `UPDATE` hay `DELETE` thẳng vào bảng.
- Bắt buộc phải vá dữ liệu bằng script: chạy tay workflow **Backup DB** trước (Actions › Backup DB › Run workflow), thử script trong một transaction trên bản sao, rồi mới chạy trên chính thức; ghi lại nguyên nhân, người làm và thời gian. Số dư quỹ, tồn kho và công nợ đều **tính từ chứng từ**, nên sửa chứng từ gốc là đủ, không cần sửa số dư.
- Bút toán kế toán bất biến: sai thì đảo (`reverseEntriesFor`), không sửa.

### 6. Nên bật để biết lỗi trước người dùng

- **Sentry** cho máy chủ và trình duyệt (`SENTRY_DSN`, `SENTRY_FRONTEND_DSN`), kèm cảnh báo email khi có lỗi mới.
- **UptimeRobot** (hoặc tương tự) trỏ vào `/api/health` mỗi 5 phút; dùng gói trả phí của Render để máy chủ không "ngủ".
- Theo dõi dung lượng Neon (gói miễn phí) và kết quả workflow Backup DB hằng ngày: GitHub gửi thông báo khi workflow thất bại.

## Quy ước bắt buộc khi sửa mã

- Mọi thay đổi tồn kho đi qua `InventoryService.post(tx, …)` (huỷ đi qua `reverse`); không chỗ nào khác được sửa `StockLevel`.
- Mã chứng từ chỉ lấy từ `SequenceService.nextCode` (`DH0000012`, `PNK0000003`…).
- Mọi thao tác ghi gọi `AuditService.log(tx, …)` trong cùng giao dịch; thiếu là bộ test e2e báo đỏ (`test/audit-coverage.setup.ts`).
- Không xoá chứng từ: huỷ (`isCancelled`) hoặc ngừng dùng (`isActive = false`).
- Công nợ và số dư quỹ tính khi đọc (`common/settle.ts`, `ReceivablesService`, `PayablesService`), không lưu cột số dư.
- Máy chủ phải kiểm quyền; ẩn nút trên giao diện là chưa đủ.
- Chứng từ có ngày trong kỳ đã khoá sổ không lập / huỷ được (`common/period-lock.ts`).
- Thông báo và giao diện bằng tiếng Việt có dấu đầy đủ; giao diện theo [`design.md`](design.md).

## Ghi chú kỹ thuật theo phân hệ

Chi tiết cách từng phân hệ chạy trên máy chủ và giao diện, cho người sửa mã.

<details>
<summary><b>Giao diện: nạp danh mục, phân quyền, phiên bản, phông chữ</b></summary>

Sign-in goes to the backend (`POST /api/auth/login`), so start the backend first. Every screen reads from and saves to the database through the API; there is no in-browser demo mode.

Demo accounts (after `prisma:seed:demo` with `DEMO_USER_PASSWORD=demo1234`): `quan.ly@ninhtrang.local` (Quản lý), `ke.toan@ninhtrang.local` (Kế toán), `sale1@ninhtrang.local` (Sale), `thu.kho@ninhtrang.local` (Thủ kho). `admin@ninhtrang.local` (CEO) keeps the password from `SEED_ADMIN_PASSWORD`. The login screen never shows these. Danh mục (người dùng, chức vụ, công ty, thẻ, kho, nhóm hàng, hàng hoá, định mức, khách hàng, NCC, xe, tài khoản tiền, loại thu chi) are read from and saved to the database: `core/api/catalog-loader.service.ts` loads them into `DataStore`'s signals (`core/services/data-store.service.ts`) after sign-in, and each feature service saves through `core/api/api.service.ts`. Tồn kho and phiếu kho lập tay (nhập, xuất, chuyển, kiểm kê, huỷ) go through the API too. Đơn nhập hàng too, and its nhận hàng writes the phiếu nhập kho on the server. Đơn hàng bán and lệnh sản xuất too: giao hàng, bắt đầu sản xuất and nghiệm thu write their phiếu kho on the server, and "Thu tiền ngay" its phiếu thu. Chuyến giao hàng too (xuất kho, chốt giao, nhập trả về on the server). Phiếu thu chi too (lập, huỷ, đối trừ chọn tay / tự động); số dư quỹ comes from the server. Công nợ phải thu / phải trả on screen are read from `GET /api/receivables` and `GET /api/payables` (DebtService), and read again whenever an order, phiếu thu chi, khách hàng or NCC changes; roles without `debt.view` see none.

Phân quyền trên giao diện: the role's permissions decide which menu links, Ctrl K entries, "Thêm / Lập …" buttons and routes a user gets. One table drives all of it: `src/app/core/auth/route-access.ts`. Buttons that act in place (Duyệt, Huỷ, Xoá…) are not gated yet, and the backend must still check every call. Giá vốn and giá trị tồn are different: the server computes them (`GET /api/product-costs`, needs `product.view_cost_price` or `stock.view_value`) and the screens hide them without those rights.

Version: the sidebar shows `v<version>` from `package.json` under the name. `npm start` / `npm run build` regenerate the git-ignored `src/app/version.ts` via `scripts/write-version.mjs`. Bump the number for a release in `frontend/` with `npm version patch --no-git-tag-version` (fixes), `minor` (new features) or `major`. The sidebar mark shows the company logo once one is uploaded in Thiết lập › Thông tin công ty, else "NT".

Fonts are self-hosted from `@fontsource/be-vietnam-pro` and `@fontsource/jetbrains-mono` (wired in `angular.json`), so the app works offline / behind a firewall.

</details>

<details>
<summary><b>API: quy ước chung, danh mục</b></summary>

API conventions (Đợt 0): Decimal columns come back as JSON numbers (`common/decimal.interceptor.ts`); document codes come from `prisma/sequence.service.ts` (atomic, synced with existing codes on boot); duplicate / missing / referenced rows answer 409 / 404 / 409 with a Vietnamese message (`common/prisma-exception.filter.ts`); `GET /api/auth/me` returns the user and the role's permissions, read from the database on every request, so role edits and locked accounts apply at once. Date-only fields are `@db.Date`: send them as `YYYY-MM-DD`.

Wired end to end (Đợt 1): users, roles, company, tags, warehouses, categories, products (+ units, images, import, định mức), customers (+ addresses, tags), suppliers (+ danh mục hàng theo NCC), vehicles, cash accounts, cash categories — under `src/modules/`. Danh mục reads are open to every signed-in user (other screens show those names); writes need the matching permission. Full user accounts need `user.view`, roles need `position.view` or `user.view`, supplier purchase prices need `supplier.view`.

</details>

<details>
<summary><b>Kho, giá vốn, tồn tối thiểu</b></summary>

Kho (Đợt 2): `src/modules/inventory/` — `InventoryService.post()` is the only code that changes `StockLevel` (NHAP +, XUAT −, CHUYEN −/+, KIEM_KE ± the difference to the book stock read under a row lock); cancelling reverses it, and a voucher made by another document can only be cancelled there. Xuất quá tồn is allowed and flagged, as before. Each kind of phiếu needs its own permission; without `stock.import_price` the purchase price of a phiếu nhập is dropped (and the frontend hides the column). Later modules call `post()` inside their own transaction.

Giá vốn (Pha 1.3): bình quân gia quyền di động per mặt hàng (mọi kho), kept in `Product.avgCost` by `InventoryService.post` / `reverse` under a row lock. A phiếu nhập moves the average (its own cost: `unitCost` from the chứng từ gốc, else `unitPrice`, else the average); every other line goes out, across or is counted at the average. Each line stores the cost it moved at (`WarehouseVoucherLine.unitCost`) — giá vốn chốt lúc xuất. Hàng trả về (phiếu trả hàng, xe về kho) goes back in at the cost it left at; thành phẩm come in at vật tư đã xuất ÷ số làm được; huỷ a phiếu nhập takes its goods back out of the average. Lãi gộp, hàng bán dưới giá vốn and Tổng quan use the frozen cost of each order's phiếu xuất (or its chuyến's); `GET /api/product-costs` returns today's average. `avgCost` and `unitCost` never go out with products or phiếu kho. Migration `20261024120000_p1_3_moving_average_cost` starts the average from the old estimate (giá nhập gần nhất, định mức).

Tồn tối thiểu (Pha 1.8): Tồn kho shows "Gợi ý đơn nhập" when vật tư are under their tồn tối thiểu and the đơn nhập on the way (Nháp included) do not cover it (`features/inventory/reorder.rules.ts`). The dialog groups them by nhà cung cấp (cheapest in the NCC's danh mục, else the last one bought from), suggests tối thiểu − tồn − đang về rounded up, and opens a new đơn nhập with the picked lines (`history.state.reorder`) — nothing is saved until Lập đơn. `/kho/ton-kho?belowMin=true&reorder=1` opens it directly.

</details>

<details>
<summary><b>Mua hàng</b></summary>

Mua hàng (Đợt 3): `src/modules/purchasing/` — đơn nhập hàng (lập, sửa khi Nháp, gửi NCC = `purchase.approve`, nhận hàng = `purchase.receive`, hoàn tất, huỷ khi chưa nhận gì). Nhận hàng locks the order row, caps each line at what is left, and posts one phiếu nhập kho per kho through `InventoryService.post()` in the same transaction, with the purchase price per base unit. Totals are derived from the lines, never stored. Editing sends the `updatedAt` it loaded; a stale copy gets 409 "vừa được người khác lưu". `GET /api/payables` (`debt.view`) computes công nợ phải trả with the same đối trừ as the frontend (`src/common/settle.ts`).

</details>

<details>
<summary><b>Bán hàng, sản xuất, trả hàng, báo giá</b></summary>

Bán hàng & sản xuất (Đợt 4): `src/modules/sales/` — đơn hàng bán (lập, sửa trước khi sản xuất/giao, huỷ, kết thúc đơn, giao hàng) and lệnh sản xuất (lập từ đơn với định mức chụp lại, bắt đầu = xuất vật tư từ kho ngầm định, nghiệm thu = nhập số đạt vào Kho thành phẩm, huỷ). Totals and status are derived with the same rules as the frontend (`sales-order.rules.ts`); the order row is locked during each step. Without `order.update_price` a line must keep the list price for the customer type. `GET /api/receivables` (`debt.view`) computes công nợ phải thu. A seller (`order.create`) without `order.view_all` only gets — and only changes (sửa, huỷ, kết thúc, giao, trả hàng, lập lệnh SX) — the orders they sell or made (`order-access.ts`); roles that do not sell (Thủ kho, giao hàng) see all of them, since they ship them. Tỷ lệ quy đổi of each line (đơn bán, báo giá, đơn nhập) is taken from the mặt hàng's ĐVT, never from the request. Giao hàng hoá always leaves a kho (the one chosen, else the line's; none → refused). An order on a chuyến not yet back (gom đơn / đã xuất kho) cannot be huỷ or kết thúc, and while its goods are on the truck it is delivered only through the chuyến's chốt giao, which never counts more than the line still owes; a chuyến with a đơn huỷ or kết thúc refuses to xuất kho.

Trả hàng bán (Pha 1.5): `src/modules/sales/returns.ts` — `POST /api/sales-orders/:id/returns` (`order.return`: CEO, Quản lý, Kế toán) takes back part of what the customer RECEIVED (≤ đã nhận − đã trả). One phiếu `TH…` per return: the goods go back into a kho through a phiếu "Nhập trả về" (`InventoryService.post`), the value — the returned share of each line's total, VAT included, after chiết khấu — lowers the order's công nợ (an đối trừ in `GET /api/receivables`) and doanh thu on the return's date (negative revenue lines with `returnCode`). `POST …/returns/:returnId/cancel` undoes the phiếu kho; the phiếu stays, marked huỷ. Bỏ chốt giao is refused while the order has a live return. Money already paid back to the customer is a phiếu chi, as before.

Giảm giá hàng bán (TK 5213): `src/modules/sales/allowances.ts` — nút "Giảm giá hàng bán" trên đơn hàng bán (cùng quyền `order.return`, nay ghi nhãn "Nhận hàng trả lại, giảm giá hàng bán"). Hạ giá phần hàng khách ĐÃ NHẬN, không có hàng đi hay về. Mỗi lần một phiếu `GG…`, nhập theo dòng hàng số giảm **chưa thuế**; thuế GTGT tính theo thuế suất của dòng. Mỗi dòng giảm tối đa bằng phần khách đã nhận trừ phần đã trả hàng và đã giảm giá (`POST /api/sales-orders/:id/allowances/limits`, `POST …/allowances`). Tác dụng vào ngày lập phiếu: công nợ phải thu giảm gồm thuế (một khoản đối trừ trong `GET /api/receivables`, nhãn "Giảm giá hàng bán"), doanh thu có dòng âm (`returnCode` = mã GG, không tính là lần mua), bút toán **Nợ 5213 + Nợ 3331 / Có 131**; Kết quả kinh doanh hiện dòng "Các khoản giảm trừ doanh thu" (B02-DNN mã 02 = 5211 + 5212 + 5213), doanh thu thuần trừ giảm trừ, và kết chuyển cuối kỳ / thuế TNDN tính trên doanh thu thuần. `POST …/allowances/:id/cancel` đảo bút toán, phiếu còn lại, đánh dấu huỷ; kỳ đã khoá sổ chặn cả lập và huỷ. Bỏ chốt giao bị từ chối khi đơn còn phiếu giảm giá. Hệ thống tài khoản có thêm 521 / 5211 chiết khấu thương mại / 5212 hàng bán bị trả lại / 5213 (hai TK đầu chưa có chứng từ tự sinh: dùng bút toán tay). **Chưa làm:** hoá đơn điện tử điều chỉnh giảm gắn với phiếu giảm giá (hoá đơn đã phát hành thì lập hoá đơn điều chỉnh ở Hoá đơn bán ra), bản in phiếu giảm giá. Migration `20261123100000_sales_allowances`; test `backend/test/allowances.e2e-spec.ts` (database `nt_qa_allow`).

Báo giá (Pha 1.4): `src/modules/sales/quotations.ts` — `GET/POST /api/quotations`, `PUT /api/quotations/:id`, `POST …/:id/cancel` (quyền `quote.view` / `quote.create` / `quote.update` / `quote.cancel`: CEO, Quản lý, Sale; Kế toán chỉ xem). Báo giá `BG…` có cùng dòng hàng, đơn giá theo bảng giá của loại khách, chiết khấu và thuế như đơn bán, nhưng không trừ kho, không ghi công nợ, không xét hạn mức. Trạng thái lưu: Mới / Đã lập đơn / Huỷ; "Hết hạn" chỉ suy ra từ `validUntil` trên màn hình. Lập đơn: màn `/bao-gia/:id` mở `/don-hang/them-moi?quoteId=…` điền sẵn; `POST /api/sales-orders` với `quotationId` khoá báo giá, bắt buộc cùng khách, giữ đơn giá báo (kể cả với người không có `order.update_price`), rồi chuyển báo giá sang Đã lập đơn và nối `Quotation.orderId` (đơn trả về `quotationCode`). Người bán không có `order.view_all` chỉ thấy báo giá mình lập hoặc đứng tên. Migration `20261024130000_p1_4_quotations`.

</details>

<details>
<summary><b>Bảng giá và khuyến mãi</b></summary>

Bảng giá & khuyến mãi (Pha 1.6): `src/modules/pricing/pricing.module.ts`. **Bảng giá riêng** (`/api/price-lists`, lập/sửa cần `pricelist.manage`): giá theo mặt hàng + ĐVT, gán cho khách bằng `Customer.priceListId`. Giá trên dòng (`priceFor`, giống nhau ở `backend/src/modules/sales/sales-order.rules.ts` và frontend `sales-order.rules.ts`): giá bảng đúng ĐVT → giá ĐVT chính của bảng × tỷ lệ → giá lẻ/sỉ/dropship như cũ; bảng ngừng dùng thì bỏ qua. Server kiểm tra đơn giá với bảng giá của khách cho người không có `order.update_price`. **Khuyến mãi** KM… (`/api/promotions`, lập/sửa/dừng cần `promotion.manage`; CEO, Quản lý): `GIAM_HANG` (giảm % hoặc số tiền mỗi ĐVT chính), `GIAM_DON` (đơn từ ngưỡng giảm % / số tiền), `BAC_THANG` (bậc số lượng theo ĐVT chính), `TANG_HANG` (mỗi đủ X tặng Y); phạm vi mọi khách / theo loại khách / theo bảng giá; áp theo ngày chứng từ. Form đơn hàng và báo giá tính khuyến mãi (`features/sales-orders/promotion.rules.ts`): tự điền chiết khấu dòng và chiết khấu cả đơn (trừ chỗ gõ tay), dựng lại dòng hàng tặng, công tắc "Áp khuyến mãi". Server lưu `promotionId` trên dòng / đơn / báo giá và ép dòng `isGift` về chiết khấu 100% (thành tiền 0, vẫn xuất kho khi giao). Người không có quyền `order.discount` ("Chiết khấu ngoài khuyến mãi"; CEO, Quản lý — Sale không) chỉ được chiết khấu dòng, chiết khấu cả đơn và hàng tặng trong mức khuyến mãi đang chạy theo ngày chứng từ, tính lại trên server bằng `src/modules/pricing/promotion.rules.ts` (cùng quy tắc với form), hoặc giữ nguyên mức chứng từ đã có (đơn sửa lại, đơn lập từ báo giá); form khoá ô chiết khấu với họ. Migration `20261025100000_order_discount_permission`. Migration `20261024140000_p1_6_price_lists_promotions`.

</details>

<details>
<summary><b>Giao hàng</b></summary>

Giao hàng (Đợt 5): `src/modules/delivery/` — chuyến (lập, xếp đơn, xuất kho một lượt, chốt giao / bỏ chốt từng đơn, xe về kho nhập lại hàng khách không nhận, hoàn tất, huỷ khi chưa xuất, chi phí chuyến). Loads and chốt giao are stored per order line; totals are derived. Chốt giao moves the order (Giao một phần / Hoàn thành / Trả toàn bộ) and makes the "Thu tiền ngay" phiếu thu; bỏ chốt cancels it again. Each step answers the chuyến and the orders it touched.

</details>

<details>
<summary><b>Thu chi, VietQR, nhắc nợ</b></summary>

Thu chi (Đợt 6): `src/modules/cash/` — phiếu thu / phiếu chi (lập = `voucher.create_receipt` / `voucher.create_payment`, huỷ = `voucher.cancel`; huỷ keeps the phiếu, marked huỷ). A phiếu tied to a khách hàng / NCC settles their công nợ: "Chọn tay" allocations must name that partner's own documents and may not exceed the phiếu; the rest goes to the earliest due khoản when công nợ is read. Số dư quỹ is not stored: each tài khoản tiền's balance = số dư đầu kỳ + thu − chi of the phiếu chưa huỷ (migration `dot6_derived_cash_balance` moved the old stored balances into số dư đầu kỳ).

Pha 2 — VietQR, thông báo công nợ, nhắc nợ: **VietQR** tạo ngay trên trình duyệt theo chuẩn NAPAS/EMVCo (`frontend/src/app/shared/vietqr/vietqr.ts`, CRC16-CCITT; ảnh bằng gói `qrcode`, không gọi dịch vụ ngoài) từ `CashAccount.bankBin` (mã BIN 6 số, chọn ngân hàng ở Thu chi › Tài khoản tiền) + số tài khoản + số tiền + nội dung `KH… TT CONG NO`. **Thông báo công nợ** (Sổ chi tiết công nợ phải thu › "Thông báo công nợ"): in các chứng từ còn nợ, hạn, quá hạn, số cần thanh toán, bằng chữ và mã QR. **Nhắc nợ** (`/cong-no/nhac-no`; `src/modules/sales/reminders.ts`, `GET/POST /api/debt-reminders`, ghi cần `debt.remind`: CEO, Quản lý, Kế toán): khách quá hạn / đến hạn trong 7 ngày, tin soạn sẵn (sao chép, mở Zalo, gọi, SMS, email) kèm QR, ghi nhận kênh, ghi chú, hẹn trả; số nợ lúc nhắc lấy từ `ReceivablesService`. Migration `20261024150000_p2_vietqr_debt_reminders`.

**Nhắc nợ tự động** (`/cong-no/nhac-no-tu-dong`; `backend/src/modules/reminders/`, `/api/auto-reminders`): mỗi ngày gửi một tin cho khách quá hạn (hoặc sắp đến hạn) qua email, SMS brandname hoặc Zalo ZNS; bỏ qua khách vừa được nhắc, đang hẹn trả hoặc bị đánh dấu không nhắc. Email dùng Hệ thống › Email gửi đi. SMS và Zalo đi qua eSMS (khoá API lưu mã hoá), khách tự đăng ký brandname hoặc mẫu ZNS và trả phí tin; mã 100 của eSMS chỉ nghĩa là họ đã nhận yêu cầu. Bộ hẹn giờ chạy trong máy chủ: nếu Render ngủ, tin gửi khi máy chủ thức lại, từ giờ đã hẹn đến 20h. Chưa thử với tài khoản eSMS thật.

</details>

<details>
<summary><b>Nghiệp vụ kế toán theo MISA: công nợ theo đợt, trả lại hàng mua, khoá sổ, quỹ</b></summary>

Nghiệp vụ kế toán theo MISA (rà soát 25/10/2026):
- **Công nợ theo từng đợt** — mỗi lần khách nhận hàng (giao tại kho, hoặc chốt giao trên chuyến) ghi một `SalesOrderDelivery`, mỗi lần nhận hàng của đơn nhập một `PurchaseOrderReceipt`. Công nợ phải thu / phải trả là một khoản cho mỗi đợt (`DH0000012`, `DH0000012·2`…), hạn tính từ ngày của đợt đó (`common/debt-rows.ts › chargesOfOrder`). Phiếu thu chi "Chọn tay" theo mã đơn trả các đợt của đơn, đợt đến hạn sớm trước (`settle.ts`, trường `group`). Đơn giao / nhận trước khi có bảng đợt vẫn là một khoản như cũ. Bỏ chốt giao xoá đợt của chuyến đó.
- **Trả lại hàng mua** `TLM…` (`src/modules/purchasing/purchase-returns.ts`, quyền `purchase.return`: CEO, Quản lý, Kế toán): `POST /api/purchase-orders/:id/returns`, `POST …/:returnId/cancel`. Trả tối đa số đã nhận chưa trả; phiếu xuất kho đi theo **giá mua** (không theo bình quân — giá vốn bình quân được tính lại như thể hàng đó chưa từng nhập); giá trị số lượng × đơn giá × (1 + VAT) giảm công nợ phải trả vào ngày trả. Số đã nhận trên đơn giữ nguyên. Giá trị trả ẩn với chức vụ không xem giá nhập.
- **Khoá sổ kỳ kế toán** — `CompanyInfo.lockDate`, đổi ở Thiết lập › Thông tin công ty (`PUT /api/company/lock-date`, quyền `period.lock`: CEO, Quản lý, Kế toán). Chứng từ có ngày ≤ ngày khoá không lập / huỷ được: mọi phiếu kho (`InventoryService.post` / `reverse`), giao hàng, nhận hàng, trả hàng bán / mua, phiếu thu chi, thu tiền ngay, chốt giao (`common/period-lock.ts`).
- **Không chi vượt tồn quỹ** — phiếu chi bị từ chối khi tồn quỹ của tài khoản (tại ngày phiếu và hiện tại) không đủ; huỷ phiếu thu cũng vậy (tiền ra khỏi quỹ lại). Quyền `voucher.overdraw` (CEO, Quản lý) chi / huỷ vượt được, Nhật ký ghi lại.
- **Chốt giao** chỉ tài xế ghi trên chuyến (trùng tên người dùng) hoặc người có `trip.update`. Danh sách / chi tiết đơn bán cần `order.view`.
Migration `20261025110000_period_lock_overdraw_purchase_returns`.

Rà soát 27–28/10/2026:
- **Ngày nghiệp vụ theo giờ Việt Nam** — mọi "hôm nay" của chứng từ lấy từ `vnDay()` (`src/common/text.ts`, `Asia/Ho_Chi_Minh`); máy chủ chạy UTC nên trước đây 0h–7h sáng bị ghi sang ngày hôm trước.
- **Hạn mức công nợ** kiểm trong transaction lưu đơn, khoá dòng khách hàng: hai đơn lưu cùng lúc không cùng lọt.
- **Thu tiền ngay** — phiếu thu tự lập trỏ tới đơn (`CashVoucher.salesOrderId`) và đợt giao (`salesOrderDeliveryId`); bỏ chốt giao chỉ huỷ phiếu của đợt đó.
- **Hoá đơn theo đợt giao** — `SalesOrderDeliveryLine` ghi số nhận từng dòng mỗi đợt; Xem trước hoá đơn GTGT chọn đợt, ngày lập = ngày giao của đợt, tiền khớp công nợ của đợt.
- **Giao không vượt số còn phải giao** — giao tại kho và chốt giao trên chuyến từ chối số lớn hơn số còn phải giao / số trên xe, không tự cắt bớt.
- **Giá bán tối thiểu** — `Product.minPrice` (ĐVT chính, chưa thuế; 0 = không giới hạn, sửa cần `product.update_price`). Đơn giá thực thu của dòng (sau chiết khấu dòng và phần chiết khấu cả đơn) trên đơn bán / báo giá không thấp hơn giá này × tỷ lệ quy đổi, trừ người có `order.below_min_price` (CEO, Quản lý) hoặc dòng chứng từ đã có với giá đó. Quy tắc `belowMinPrice` giống nhau ở hai bản `sales-order.rules.ts`.
- **Lệnh sản xuất kèm đơn gốc chỉ đọc** — `GET /api/production-orders` trả `sourceOrder` (mã, khách, ngày cần giao, quy cách các dòng thành phẩm đó, không có giá), để Nhân viên xưởng thấy đơn mà không cần `order.view`.

- **Ngày chứng từ** (`documentDay`, `src/common/period-lock.ts`) — xuất kho chuyến, chốt giao, xe về kho, bắt đầu / nghiệm thu sản xuất, nhận hàng mua chọn được ngày; mọi ngày chứng từ (cả phiếu kho tay, phiếu thu chi) không sau hôm nay, không trước mốc trước đó, không thuộc kỳ khoá sổ.
- **Nhận hàng mua** từ chối số vượt số còn phải nhận; ngày nhận của đơn là lần nhận muộn nhất.
- **Xuất quá số tồn** (Thiết lập › Thông tin công ty › Xuất kho, `CompanyInfo.allowNegativeStock`, đổi cần `company.update`): mặc định cho phép như trước; tắt thì mọi phiếu làm tồn kho âm (giao hàng, chuyến, vật tư sản xuất, phiếu tay, huỷ phiếu nhập) bị từ chối, trừ quyền `stock.overdraw` (CEO, Quản lý). Huỷ phiếu kho khoá phiếu.
- **Ngoại tệ** (as MISA) — đơn xuất khẩu thu bằng ngoại tệ nhập đơn giá nguyên tệ (`SalesOrderLine.unitPriceFx`); máy chủ quy đổi đơn giá VND theo tỷ giá của đơn. Công nợ, doanh thu ghi bằng VND quy đổi; hoá đơn xem trước ghi đơn giá, số tiền nguyên tệ và tổng quy đổi VND.
- **Hoá đơn điều chỉnh giảm** — mỗi phiếu trả hàng chưa huỷ có một bản xem trước hoá đơn điều chỉnh giảm (số âm, lý do, đơn gốc) trong Xem trước hoá đơn.

Migration `20261027100000_pay_now_link_delivery_lines`, `20261028100000_min_sale_price`, `20261028120000_stock_overdraw`, `20261028130000_sales_line_fx_price`. Số quyền: CEO 113 · Quản lý 104 · Kế toán 52.

</details>

<details>
<summary><b>Phân trang phía máy chủ</b></summary>

Phân trang phía máy chủ (Pha 1.1, đợt 1 — đơn hàng bán): lúc đăng nhập app chỉ nạp đơn còn mở + 90 ngày gần nhất (`GET /api/sales-orders?recentDays=90`). Danh sách Đơn hàng bán gọi `GET /api/sales-orders/page` (`src/modules/sales/sales-order-page.ts`): kỳ, thẻ, khách, người bán, người lập lọc trong DB; tìm không dấu, khoảng giá trị, trễ hẹn, trạng thái, sắp xếp, cắt trang và tổng tính trên máy chủ bằng `orderToApi` nên khớp màn hình đơn. Đơn cũ mở theo id (`SalesOrderService.ensure`) hoặc theo lô `?ids=` / `?codes=` (chuyến, lệnh SX, báo giá, phiếu thu). Thống kê khách hàng (`/api/sales-orders/customer-stats`) và số đơn gắn thẻ (`/api/tags/usage`) tính trên toàn bộ lịch sử. Còn tính trên phần đã nạp: hoạt động người dùng, tìm nhanh Ctrl K, nút đơn trước/sau, giá nhập gần nhất khi lập đơn nhập / phiếu nhập.

Đợt 2 — phiếu kho, phiếu thu chi, đơn nhập, cùng cách: lúc đăng nhập nạp 90 ngày gần nhất (`?recentDays=90`; đơn nhập còn mở thì nạp bất kể ngày). Danh sách gọi `GET /api/warehouse-vouchers/page`, `/api/cash-vouchers/page`, `/api/purchase-orders/page` (`warehouse-voucher-page.ts`, `cash-voucher-page.ts`, `purchase-order-page.ts`; phần dùng chung ở `src/common/paging.ts`): số phiếu theo loại / kho, thẻ tổng thu chi của kỳ, số đơn theo trạng thái đều tính trên máy chủ; giá nhập vẫn bị bỏ trước khi lọc với chức vụ không được xem. Phiếu / đơn cũ đọc khi cần qua `core/api/on-demand.ts`: theo id (`?ids=`), phiếu kho của một đơn / lệnh / chuyến (`?relatedId=&relatedCode=`), phiếu thu nhắc tới một đơn (`?ref=`). Tính trên toàn bộ lịch sử: số đơn nhập theo NCC (`/purchase-orders/supplier-stats`), số phiếu và số dòng chứng từ theo kho (`/warehouse-vouchers/usage`), số phiếu theo tài khoản tiền / loại thu chi (`/cash-vouchers/usage`), thẻ kho của hàng hoá, tab phiếu kho của kho, đơn nhập và thanh toán của NCC. Bộ lọc theo cột trên ba danh sách này đã bỏ (như đơn hàng bán).

</details>

<details>
<summary><b>Ảnh hàng hoá trên Cloudflare R2</b></summary>

Ảnh hàng hoá (Pha 1.2): có đủ 5 biến `R2_*` thì form hàng hoá thu nhỏ ảnh như cũ rồi gửi `POST /api/uploads/images` (`backend/src/storage/`, cần `product.create` hoặc `product.update`); máy chủ kiểm tra file (PNG / JPEG / WebP theo byte đầu, tối đa 8 MB), lưu vào bucket tại `<mã doanh nghiệp>/products/<uuid>.<đuôi>` và trả địa chỉ https để hàng hoá giữ. `GET /api/uploads/status` cho form biết kho ảnh bật hay chưa; chưa bật thì ảnh vẫn là data: URL trong DB như trước, nên bản chưa cấu hình không đổi gì. CSP `img-src` tự thêm nguồn của `R2_PUBLIC_URL`. Logo công ty tải lên sau khi bật R2 cũng nằm trong bucket (`<mã doanh nghiệp>/logo/`); máy chủ đọc lại và trả về dạng data: URL, nên in, PDF và favicon không cần cấu hình CORS.

Lập một lần: Cloudflare › R2 › tạo bucket → bật địa chỉ công khai (tên miền riêng, hoặc r2.dev để thử) → tạo API token "Object Read & Write" chỉ cho bucket đó → điền 5 biến trên Render. Chuyển ảnh cũ: `npm run storage:migrate-images` (chỉ đếm) rồi `npm run storage:migrate-images -- --apply`; chạy mỗi doanh nghiệp một lần với `DATABASE_URL` và `TENANT_CODE` của nó, lặp lại an toàn. Dọn ảnh không còn dùng: `npm run storage:clean-images` (chỉ liệt kê) rồi `-- --apply` để xoá; chỉ xoá file quá 7 ngày mà không hàng hoá hay logo nào trỏ tới.

</details>

<details>
<summary><b>Nhập Excel có xem trước</b></summary>

Nhập Excel có xem trước (Pha 1.9): `src/common/import.ts` — `runImport` chạy mỗi dòng trong một savepoint (dòng lỗi rollback riêng, ghi lý do, dòng khác vẫn vào) và `dryRun: true` rollback cả giao dịch nên xem trước đúng như khi lưu (quyền, độ dài, trùng…) mà không đổi gì; trả `{ rows: [{ row, action: create|update|unchanged|error, code, name, changes, errors }] }`. `POST /api/customers/import`, `POST /api/suppliers/import` (màn hình gửi ô thô theo khoá cột, máy chủ đọc và kiểm tra: có mã → cập nhật, ô trống giữ nguyên; không mã → thêm mới; trùng điện thoại / MST với bản ghi đã có bị chặn), `POST /api/products/import` (trình duyệt vẫn đọc file như trước, máy chủ kiểm tra từng dòng bằng `CreateProductDto`). Mỗi lần nhập thật ghi một dòng nhật ký tổng (`customer.import`…), từng bản ghi ghi như sửa trên form; chạy thử đánh dấu `AuditContext.readOnly`. Giao diện: `shared/import/` (`ExcelImportDialogComponent`, `ImportPreviewComponent`), nút "Nhập Excel" ở Khách hàng và Nhà cung cấp.

</details>

<details>
<summary><b>In ấn, màu hiển thị, nhật ký hoạt động</b></summary>

In ấn (Pha 1.10): every printout is `<app-print-document>`; `<app-print-menu kind="…">` prints it on A4, A5 or a K80 thermal roll (the paper is remembered per kind of document in the browser). Đơn hàng bán, phiếu giao hàng, phiếu thu/chi and phiếu kho offer all three; đơn nhập hàng and phiếu soạn hàng A4/A5; báo cáo stay A4. Layout rules: `design.md` › Print.

Màu hiển thị (Đợt 8): one set per company on the `CompanyInfo` row — `GET /api/company/display-colors` for every signed-in user, `PUT` (the whole set; only changed colours are stored) needs `company.update`.

Nhật ký hoạt động (Đợt 9): `src/audit/`. Every write logs one line through `AuditService.log(tx, …)` inside its own transaction (who, what, which record, a Vietnamese summary, changed fields with labels, related document codes, IP, request id); sign-in and failed sign-in are logged too. The `AuditLog` table is append-only: triggers refuse UPDATE, DELETE and TRUNCATE (migration `dot9_audit_log`, which also turned the creation / cancellation of existing documents into their first history lines). Safety net: `AuditContextInterceptor` records an `api.unaudited` line (and warns) for any successful POST/PUT/PATCH/DELETE that logged nothing, and `test/audit-coverage.setup.ts` fails every e2e file that produced one — a new write endpoint must call `audit.log`. Read: `GET /api/audit-logs` (needs `audit.view`; filters `from`, `to`, `userId`, `entityType`, `action` prefix, `q`, keyset `before`) for Thiết lập › Nhật ký hoạt động, and `GET /api/audit-logs/entity/:type/:id?code=` for the Nhật ký tab of a record (its view right is enough; lines of other records that name its code show to those who may open them).

</details>

## Kế toán (TT133)

Bật bằng **ngày bắt đầu ghi sổ** (Thiết lập › Thông tin doanh nghiệp) và nhập số dư đầu kỳ ở `/ke-toan/so-du-dau-ky`. Từ ngày đó, mỗi chứng từ tự sinh bút toán trong cùng giao dịch (`LedgerService.postEntry`); bút toán bất biến, sai thì đảo (`reverseEntriesFor`). Mã `BT0000001`.

- **Tự hạch toán:** giao hàng (Nợ 131 / Có 511, 3331; Nợ 632 / Có 155, 156), phiếu thu chi (TK đối ứng theo loại thu chi), nhận hàng mua (Nợ 156 / 155 / 642, 133 / Có 331), trả hàng mua và bán, hoá đơn mua không qua kho `HM…` (Nợ 641 / 642 / 635 / 811 / 242, 133 / Có 331), chuyển tiền nội bộ `CT…` (hai phiếu qua TK 113), sản xuất (154), khấu hao, phân bổ CCDC, lương.
- **Sổ sách và báo cáo:** `/ke-toan/so-nhat-ky`, `so-chi-tiet` (sổ quỹ 111, sổ tiền gửi 112, công nợ 131 / 331 theo đối tượng), `tong-hop-cong-no`, `can-doi-phat-sinh`, `ket-qua-kinh-doanh`, `can-doi-ke-toan`, `luu-chuyen-tien-te` (trực tiếp, B03-DNN), `thue-gtgt` (bảng kê bán ra / mua vào, đối chiếu 3331 / 133, khấu trừ cuối kỳ). Mã nguồn: `backend/src/modules/accounting/`.
- **Kết chuyển cuối kỳ và đóng sổ năm** (`/ke-toan/ket-chuyen`, `backend/src/modules/accounting/period-closing.ts`):
  - *Kết chuyển lãi lỗ đến hết ngày X* (`accounting.manual`): số dư các TK doanh thu và chi phí từ 01/01 đến X chuyển sang 911, lãi lỗ sang 421 (3 bút toán, source `CLOSING`). Làm được nhiều lần trong năm (cuối tháng, quý), mỗi lần sau ngày của lần trước và chỉ tính phần phát sinh mới; chỉ huỷ được lần gần nhất (`accounting.reverse`). Báo cáo kết quả kinh doanh bỏ qua bút toán kết chuyển nên vẫn đủ số; bảng cân đối cộng lãi lỗ chưa kết chuyển vào 421 nên không tính hai lần. Bút toán kết chuyển không đảo riêng ở Sổ nhật ký.
  - *Đóng sổ năm* (`accounting.opening` + `period.lock`): kết chuyển nốt đến 31/12, chuyển số dư cuối năm của mọi TK sang số dư đầu kỳ năm sau (thay số đã nhập), khoá sổ đến 31/12. Đóng theo thứ tự năm (năm sau chỉ đóng được khi năm trước đã đóng), chỉ khi đã hết năm, và từ chối nếu số dư cuối năm không cân. Số dư đầu kỳ năm đã được chuyển sang không sửa tay được. *Mở lại năm* trả ngày khoá sổ về như trước khi đóng; số dư đầu năm sau tính lại khi đóng sổ lại. Số dư chuyển sang theo tài khoản, không theo đối tượng (xem `partnerSummary`: nằm ở dòng "Chưa phân đối tượng").
  - Test: `backend/test/period-closing.e2e-spec.ts` (database `nt_qa_closing`).
- **Thuế TNDN** (`/ke-toan/thue-tndn`, `backend/src/modules/accounting/corporate-tax.ts`, quy tắc thuần ở `corporate-tax.rules.ts`): tạm tính theo quý (Q1–Q4) và quyết toán năm, luôn tính **luỹ kế từ 01/01**: lợi nhuận kế toán trước thuế (doanh thu trừ chi phí, chưa kể 821, bỏ bút toán kết chuyển) + điều chỉnh tăng (chi phí không được trừ) − điều chỉnh giảm (thu nhập miễn thuế) − lỗ chuyển (chỉ quyết toán năm) = thu nhập tính thuế; × thuế suất, trừ thuế đã ghi các kỳ trước ra số ghi kỳ này. Ghi **Nợ 821 / Có 3334** (số âm thì ngược lại: hoàn lại phần đã tạm tính). Nộp thuế bằng phiếu chi loại hệ thống "Nộp thuế TNDN" (Nợ 3334 / Có 111, 112). Các kỳ theo thứ tự Q1 → Q4 → năm, chỉ tính kỳ đã kết thúc, chỉ huỷ kỳ gần nhất (`accounting.reverse`), không đảo riêng bút toán ở Sổ nhật ký; năm đã đóng sổ thì không tính hay huỷ. Lỗ chuyển: lỗ của năm k (từ quyết toán năm) trừ được vào các năm k+1 … k+5, trừ lỗ cũ trước; gợi ý sẵn số còn dùng được, kế toán sửa được (lỗ trước khi dùng phần mềm tự nhập). Thuế suất gợi ý 20%; từ kỳ tính thuế 2025 gợi ý 15% (doanh thu năm ≤ 3 tỷ), 17% (≤ 50 tỷ) theo Luật Thuế TNDN số 67/2025/QH15 — chỉ điền sẵn, **kế toán xác nhận**. Nên quyết toán thuế năm trước khi đóng sổ năm (màn Kết chuyển cuối kỳ nhắc). Migration `20261122110000_corporate_income_tax` (TK 3334, loại thu chi, bảng `CitAssessment`); test `corporate-tax.rules.spec.ts` và `backend/test/corporate-tax.e2e-spec.ts` (database `nt_qa_cit`).
- **Xuất tờ khai cho HTKK** (nút "Xuất XML" ở màn Thuế GTGT và ở dòng Quyết toán năm của màn Thuế TNDN; mã nguồn `frontend/src/app/shared/htkk/`): tạo file XML theo cấu trúc trong bộ cài **HTKK 5.9.0** (30/12/2026). 01/GTGT dùng mẫu Thông tư 89/2026 (mã tờ khai 2032, bản 3.0.9), HTKK chỉ mở mẫu này từ kỳ tháng 10 hoặc quý 4/2026. 03/TNDN vẫn là mẫu Thông tư 80/2021 (mã 892, bản 2.9.4) vì HTKK chưa có mẫu mới, nên mã chỉ tiêu trong file khác bản in. Hàng 8% ghi vào [32], [33] và kèm phụ lục PL 204/2025/QH15 (gộp một dòng); 03/TNDN kèm phụ lục 03-1A lấy từ B02-DNN. Lần đầu chọn phường/xã, cơ quan thuế và người ký, lưu ở `CompanyInfo.taxFiling` (`PUT /api/company/tax-filing`, quyền `accounting.manual`). Danh mục địa bàn `frontend/public/htkk-areas.json` rút từ HTKK. **Khi HTKK lên bản mới:** đối chiếu `MaToKhai`, `VersionXML` trong `menu.xml` và file `.xsd` của bộ cài với `VAT_FORM`, `CIT_FORM`, rồi cập nhật danh mục. File là số liệu hỗ trợ: mở trong HTKK, xem lại các mục phần mềm liệt kê rồi mới nộp. Migration `20270103090000_tax_filing`.
- **Thuế TNCN từ bảng lương** (`/ke-toan/luong`, thẻ *Số liệu thuế TNCN*; `accounting/payroll.ts`, quy tắc quyết toán ở `pit-year.rules.ts`, file XML ở `frontend/src/app/shared/htkk/pit-return.xml.ts`):
  - **05/KK-TNCN** theo tháng hoặc quý (mã tờ khai 2036) và **05/QTT-TNCN** cả năm (mã 2075) kèm phụ lục 05-1, 05-2, 05-3; đều theo Thông tư 89/2026, bản 3.0.9. HTKK chỉ nhận 05/KK từ kỳ tháng 10 hoặc quý 4/2026 và 05/QTT từ năm 2026.
  - **Người phụ thuộc** kê từng người ở màn Nhân viên (`EmployeeDependent`), có tháng bắt đầu và kết thúc. Có danh sách thì bảng lương tự đếm theo tháng; chưa có thì dùng số nhập tay, nhưng không xuất được 05/QTT.
  - **Uỷ quyền quyết toán** đánh dấu từng người theo năm (`PitAuthorization`). Người uỷ quyền được trừ bản thân đủ 12 tháng, thuế tính lại cả năm; còn thiếu từ 50.000đ trở xuống được miễn. Người không uỷ quyền chỉ kê số đã khấu trừ.
  - **Cần kế toán xem lại:** số lấy theo kỳ lương đã chốt, không theo ngày trả lương; mọi người coi là cá nhân cư trú; chưa có từ thiện, hưu trí tự nguyện, thuế khấu trừ ở nơi khác và phân bổ thuế cho tỉnh khác. Mở file trong HTKK trước khi nộp.
  - API: `GET /api/accounting/payroll/pit-year/:year`, `POST …/pit-year/:year/authorizations`, quyền `accounting.payroll`. Migration `20270105090000_pit_returns`; test `backend/test/payroll.e2e-spec.ts`.
- **Sổ hộ kinh doanh** (`/ke-toan/so-ho-kinh-doanh`, `backend/src/modules/accounting/household-books.ts`, quy tắc thuần ở `household.rules.ts`): các sổ theo Thông tư 152/2025/TT-BTC, đọc từ chứng từ đã có, không ghi thêm bút toán nào. S1a (hộ trong mức không phải nộp thuế), S2a (tính GTGT và TNCN theo % doanh thu), S2b (chỉ GTGT), S2c (doanh thu, chi phí từ sổ cái, chi phí xếp vào các khoản a–e), S2d (từng mặt hàng, dùng lại Sổ chi tiết vật tư), S2e (từng quỹ). Doanh thu tính khi khách nhận hàng, trừ chiết khấu, trả hàng, giảm giá. Thuế trong kỳ = thuế luỹ kế từ 01/01 đến cuối kỳ − đến đầu kỳ, nên bốn quý cộng lại bằng cả năm; GTGT tính trên toàn bộ doanh thu, TNCN trên phần vượt mức không phải nộp. Thiết lập theo từng năm (bảng `HouseholdTaxYear`, quyền `accounting.manage_account`): mức doanh thu, cách tính TNCN, tỷ lệ theo ngành nghề, thuế suất, % được giảm, tài khoản chi phí thuộc khoản nào. Tỷ lệ và thuế suất chỉ là số điền sẵn lấy từ bài hướng dẫn công khai, **kế toán xác nhận** trước khi dùng. Ngành nghề theo loại hàng, chọn riêng được ở `Product.taxGroup`. In và Excel dùng chung bố cục `shared/print/household/household-books.ts`. **Chưa làm:** sổ S3a (thuế khác), tờ khai thuế của hộ. Migration `20270102090000_household_books`; test `household.rules.spec.ts` và `backend/test/household-books.e2e-spec.ts` (database `nt_qa_hkd`).
- **In sổ và báo cáo theo mẫu TT133** (khung `shared/print/tt133/`, bố cục ở `tt133-books.ts`, số liệu báo cáo ở `backend/src/modules/accounting/statements.ts` + `statements.rules.ts`): đầu trang in "Mẫu số …" kèm căn cứ Thông tư 133/2016/TT-BTC, khối ký Người lập biểu / Kế toán trưởng / Người đại diện theo pháp luật, tiêu đề cột hai tầng. A4; sổ in ngang. Các nút "In" nằm ở từng màn hình:
  - **B01b-DNN** Báo cáo tình hình tài chính (màn Bảng cân đối kế toán, chọn "tại ngày"): đủ chỉ tiêu và mã số (100…600), cột số cuối năm / số đầu năm. Công nợ 131 / 331 tách theo từng khách, nhà cung cấp (dư Nợ → phải thu / trả trước người bán, dư Có → người mua trả trước / phải trả người bán). Lãi lỗ năm nay chưa kết chuyển vào mã 517. Hỏi lại trước khi in nếu bảng không cân hoặc còn TK chưa có chỉ tiêu.
  - **B02-DNN** Kết quả hoạt động kinh doanh (cả năm hoặc từng quý, cột kỳ trước = cùng kỳ năm trước, bỏ bút toán kết chuyển), **B03-DNN** Lưu chuyển tiền tệ (trực tiếp, kỳ này và kỳ trước).
  - **Sổ:** S03a-DNN Sổ nhật ký chung (màn Sổ nhật ký chung, theo kỳ), S03b-DNN Sổ Cái (màn Sổ cái từng TK, cả năm), S04a-DNN Sổ quỹ tiền mặt (TK 111), S05-DNN Sổ tiền gửi ngân hàng (112), S12-DNN Sổ chi tiết thanh toán với người mua (người bán) (131 / 331 khi chọn một đối tượng), S19-DNN Sổ chi tiết các tài khoản (còn lại) — cùng màn Sổ chi tiết tài khoản.
  - **Cần kế toán đối chiếu:** số hiệu mẫu và mã số chỉ tiêu lấy từ các trang hướng dẫn công khai, chưa so với bản gốc của Thông tư; quy ước chuyển số dư tài khoản vào chỉ tiêu (ví dụ 141 → mã 133, 242 → mã 152, 113 → mã 110) là của phần mềm; "chi phí lãi vay" (23), "giảm trừ doanh thu" (02), cột Thuyết minh, "Trang số / STT dòng" của Sổ Cái chưa có số liệu nên để trống.
- **Sổ tài sản cố định** (`/ke-toan/so-tai-san`, `backend/src/modules/accounting/asset-book.ts`, quy tắc thuần ở `asset-book.rules.ts`, quyền `accounting.view`): đọc từ tài sản cố định và công cụ dụng cụ đã khai, không nhập thêm.
  - In **S09-DNN** (sổ cả năm), **S10-DNN** (theo nơi sử dụng, mỗi bộ phận một trang, gồm cả công cụ dụng cụ) và **S11-DNN** (thẻ từng tài sản); xuất Excel cho hai sổ. Bố cục ở `frontend/src/app/shared/print/tt133/asset-books.ts`.
  - Màn hình so nguyên giá và hao mòn với số dư TK 211, 214, báo số lệch nếu có.
  - Để trống cho kế toán ghi tay: nước và năm sản xuất, công suất, đơn vị tính, loại tài sản, chứng từ mua, phụ tùng kèm theo. Cột của ba mẫu lấy từ các trang hướng dẫn công khai, chưa so với bản gốc của Thông tư.
- **Báo cáo Hiệu quả khuyến mãi** (`/bao-cao?name=khuyen-mai`, `backend/src/modules/reports/defs/sales.defs.ts`): doanh thu, giảm giá, giá vốn hàng tặng và lãi gộp của từng chương trình theo ngày giao. Một dòng dùng hai chương trình có mặt ở cả hai, dòng tổng chỉ đếm một lần.
- **Kê khai bảo hiểm** (`/ke-toan/bao-hiem`, `backend/src/modules/accounting/insurance.ts`, quy tắc thuần ở `insurance.rules.ts`, quyền `accounting.payroll`, migration `20270107090000_insurance_declarations`): so mức lương đóng bảo hiểm của từng tháng (bảng lương đã chốt, chưa chốt thì tính thử) với những gì đã báo để đề xuất ai cần báo tăng, giảm, điều chỉnh.
  - Tháng trước đã lệch mà chưa báo thì tháng áp dụng lùi về tháng đầu tiên lệch (soát 24 tháng). Lý do giảm gợi ý theo bảng công; ốm và thai sản chung ký hiệu `O` nên người lập chọn lại. Lần đầu dùng: *Ghi nhận đã tham gia từ trước* cho người đang đóng.
  - In và xuất Excel **D02-LT** theo Quyết định 366/QĐ-BHXH ngày 29/4/2026 (21 cột A, B, 1–19; cột 18 ghi bằng lời, mẫu không có bảng mã phương án), bố cục ở `frontend/src/app/shared/print/insurance/d02-lt.ts`. Cột và cách ghi lấy từ bản mẫu và bài hướng dẫn công khai, **kế toán đối chiếu** trước khi nộp. Phần mềm không tự gửi hồ sơ cho cơ quan BHXH, chưa có mẫu TK1-TS.
  - Số phải đóng theo những gì đã báo đặt cạnh số theo bảng lương, để so với thông báo đóng hằng tháng của cơ quan BHXH. `PayrollLine.insuranceBase` giữ mức đóng trước khi áp trần; bảng lương chốt trước khi có cột này thì suy từ BHXH đã trừ.
- **Công đoạn sản xuất** (`backend/src/modules/sales/production-steps.ts`, quy tắc thuần ở `production-step.rules.ts`, migration `20270106090000_production_steps`):
  - **Quy trình** của từng thành phẩm (`/san-xuat/quy-trinh`; xem cần `bom.view`, sửa cần `bom.manage`): các công đoạn theo thứ tự, tổ, số ngày, đơn giá khoán. Lệnh sản xuất chép quy trình lúc lập; sửa quy trình sau đó không đổi lệnh đã lập, còn lệnh chưa hoàn tất sửa công đoạn riêng được (`production.approve`).
  - **Ghi sản lượng** (`POST /api/production-steps/:id/entries`, `production.update_progress`): số đạt, số hỏng, người làm. Mỗi công đoạn chỉ ghi được tới số công đoạn trước đã đạt; hàng hỏng quay lại công đoạn đầu để làm bù. Hạn từng công đoạn = ngày bắt đầu lệnh cộng dồn số ngày, tính cả ngày nghỉ.
  - **Lương khoán tự sinh**: người làm hưởng lương khoán và công đoạn có đơn giá thì mỗi lần ghi tạo một dòng lương khoán gắn với lệnh; xoá sản lượng thì dòng đó mất theo. Tháng đã chốt lương thì không ghi, không xoá được. Đơn giá và tiền khoán chỉ trả về cho người có `bom.manage` hoặc `accounting.payroll`.
  - **Tiến độ công đoạn** (`/san-xuat/cong-doan`, `production.view`): việc đang chờ của từng tổ, việc trễ, và sản lượng theo người (xuất Excel). Hộp thoại Hoàn tất lệnh gợi ý số công đoạn cuối đã đạt nhưng không bắt buộc theo.
- **Lịch sản xuất** (`/san-xuat/lich`, `backend/src/modules/sales/production-schedule.ts`, bộ xếp lịch thuần ở `production-schedule.rules.ts`, migration `20270108090000_production_schedule`; xem cần `production.view`, khai năng lực `bom.manage`, đánh dấu gấp `production.approve`):
  - **Dữ liệu vào**: phút công cho 1 ĐVT ở từng công đoạn (cột mới trong quy trình), số người và giờ làm của tổ, ngày làm trong tuần, ngày nghỉ. Tên tổ khớp chữ ở cột Tổ, không phân biệt hoa thường. Lệnh lập trước khi có phút công thì lấy của công đoạn cùng tên trong quy trình hiện tại. Thiếu phút công hoặc năng lực thì tạm tính theo số ngày và nêu chỗ thiếu.
  - **Cách xếp**: lệnh gấp trước, rồi ngày cần giao sớm hơn; mỗi lệnh lấy giờ còn trống của tổ từ hôm nay, công đoạn sau chỉ bắt đầu khi công đoạn trước xong cả lệnh. Lịch tính lại mỗi lần mở, không lưu. Phần làm bù hàng hỏng được tính vào. Lệnh chờ hàng về chỉ bắt đầu từ ngày nhà cung cấp hẹn giao; lệnh thiếu vật tư vẫn xếp như đủ và được đánh dấu. Không xét đơn bán chưa lập lệnh và lệnh không có công đoạn.
  - **Hẹn ngày đơn mới**: thử thêm một lệnh vào hàng chờ (xếp cuối, hoặc chen đầu) và báo lệnh nào đang kịp hẹn sẽ thành trễ; không ghi gì vào dữ liệu.
- **Hỗ trợ, bảo hành sau bán** (`/ho-tro`, `/api/support-tickets`, `backend/src/modules/support/support.module.ts`, quy tắc thuần ở `support.rules.ts`; xem cần `ticket.view`, lập và xử lý cần `ticket.manage`; người phụ trách chỉ có quyền xem vẫn ghi được tiến độ việc của mình):
  - Yêu cầu `YC…` có loại, khách, đơn, mặt hàng, serial, người phụ trách, hạn xử lý; trạng thái Mới → Đang xử lý ⇄ Chờ khách → Đã xong hoặc Đã huỷ, mở lại được. Mỗi lần ghi tiến độ hay đổi trạng thái lưu ở `SupportTicketNote`, chỉ thêm, không sửa.
  - Không ghi sổ, không động kho. Đổi, trả hàng và giảm giá vẫn làm ở đơn bán; trang yêu cầu chỉ hiện các phiếu đã có của đơn đó. Hàng khách gửi lại để sửa ghi bằng ngày nhận và ngày trả, có phiếu tiếp nhận in cho khách; còn giữ hàng thì chưa đóng được, trừ khi kết quả là đổi hàng hoặc nhận lại hàng.
  - Tra bảo hành (`/ho-tro/tra-bao-hanh`) theo serial, mã đơn, số điện thoại hoặc khách; cần thêm `order.view` và người bán chỉ thấy đơn của mình. Hạn bảo hành = ngày giao + `Product.warrantyMonths`; đơn cũ không có đợt giao thì lấy ngày giao trên đơn. Hạn chốt vào yêu cầu lúc lập.
  - Thông báo có yêu cầu quá hạn và chưa giao ai. Thống kê (`/ho-tro/thong-ke`): số yêu cầu theo mặt hàng, thời gian xử lý, xong sau hạn.
- **Nhu cầu vật tư cho sản xuất** (`/san-xuat/vat-tu`, `GET /api/material-needs`, `backend/src/modules/sales/material-needs.ts`, quy tắc thuần ở `material-needs.rules.ts`; xem cần `production.view`, lập đơn mua cần `purchase.create`, không trả giá mua):
  - **Cách chia**: lệnh chưa bắt đầu xếp theo thứ tự của Lịch sản xuất, lần lượt lấy tồn mọi kho, rồi hàng đang về có ngày hẹn, rồi hàng đang về chưa rõ ngày; phần còn lại là thiếu. Đơn mua còn nháp hoặc đã quá hẹn coi như chưa rõ ngày. Định mức lấy bản chụp trên lệnh, không có thì lấy định mức hiện tại. Có thể tính thêm đơn bán chưa lập lệnh.
  - **Số mua và hạn đặt**: chỉ đề xuất món sản xuất đang thiếu, gồm cả phần giữ tồn tối thiểu, làm tròn lên. Hạn đặt = ngày dự kiến bắt đầu của lệnh sớm nhất bị thiếu trừ số ngày giao hàng của nhà cung cấp (`Supplier.leadDays`). Nhà cung cấp gợi ý như ở Gợi ý đơn mua của Tồn kho.
  - **Ngày hẹn giao** (`PurchaseOrder.expectedDate`): nhập lúc lập đơn mua, sửa được khi đơn đã gửi mà chưa nhận đủ (`PUT /api/purchase-orders/:id/expected-date`, quyền `purchase.update`).
  - **Giới hạn**: chỉ tính một cấp định mức; bộ phận là thành phẩm bị thiếu thì báo cần làm thêm, không tính tiếp vật tư của nó. Đơn bán giao thẳng vật tư không giữ phần tồn.
  - Migration `20270109090000_material_needs`; test `backend/test/material-needs.e2e-spec.ts` (database `nt_qa_material`).
- **Chi phí mua hàng phân bổ vào giá nhập** (`backend/src/modules/purchasing/purchase-bills.ts`, quy tắc thuần ở `landed-cost.rules.ts`): trên màn Hoá đơn mua hàng, dịch vụ (`/hoa-don-mua`) một dòng có thể chọn "Chi phí mua hàng — phân bổ vào giá nhập" (mã `GIA_NHAP`, không phải TK) rồi chọn **đơn nhập** nhận chi phí và cách chia (theo giá trị hàng hoặc số lượng hàng). Phần chưa thuế của các dòng đó chia cho hàng đã nhận của đơn (trừ phần đã trả NCC, bỏ dịch vụ), làm tròn đồng và tổng luôn khớp. Mỗi mặt hàng: phần ứng với hàng còn trong kho (tồn mọi kho / số nhận của đơn) cộng vào **giá bình quân** (`Product.avgCost`) và vào 156 / 155 (thành phẩm); phần ứng với hàng đã bán vào 632. Bút toán **Nợ 156 / 155 + Nợ 632 + Nợ 133 / Có 331** của nhà cung cấp dịch vụ (công nợ phải trả, thuế đầu vào, số hoá đơn NCC dùng chung với hoá đơn mua thường); một hoá đơn trộn được dòng chi phí thường (642…) với dòng `GIA_NHAP`. Huỷ hoá đơn đảo bút toán và trả giá bình quân về (theo tồn hiện tại); kết quả chia lưu ở `PurchaseCostAllocation`. **Giới hạn:** chỉ chia cho hàng đã nhận lúc ghi hoá đơn (hàng nhận sau không được cộng thêm), giá nhập ghi trên phiếu nhập kho cũ giữ nguyên (chỉ giá bình quân và sổ cái đổi), phần cộng vào 632 chưa thấy trong lãi gộp ước tính ở báo cáo bán hàng (báo cáo dùng giá vốn đã chốt lúc xuất). Migration `20261123110000_purchase_landed_cost`; test `landed-cost.rules.spec.ts` và `backend/test/landed-cost.e2e-spec.ts` (database `nt_qa_landed`).
- **Hoá đơn NCC và thuế đầu vào:** mỗi lần nhận hàng lưu ký hiệu, số, ngày hoá đơn NCC và tách thuế theo thuế suất (`PurchaseOrderReceipt.taxBreakdown`); lần nhận chưa có số hoá đơn không vào bảng kê mua vào.
- **Chuyển tiền nội bộ, kiểm kê quỹ, đối chiếu sao kê:** `backend/src/modules/cash/` (`cash-transfers.ts`, `cash-counts.ts`, `bank-reconciliation.ts`). Phiếu của chuyển tiền mang loại thu chi hệ thống (`transfer-categories.ts`), chỉ lập và huỷ qua chuyển tiền, và không tính vào thu, chi của dashboard, báo cáo thu chi, thẻ tổng danh sách phiếu.
- **Tạm ứng nhân viên `TU…`** (`/thu-chi/tam-ung`, `backend/src/modules/cash/advances.ts`, quy tắc thuần ở `advance.rules.ts`): chi tạm ứng bằng phiếu chi (Nợ 141 / Có tiền); quyết toán nhiều lần theo chứng từ (Nợ chi phí, 133 / Có 141, source `ADVANCE`), thừa thì phiếu thu hoàn lại, thiếu thì phiếu chi thêm. Hoá đơn trên quyết toán vào bảng kê mua vào. Phiếu của tạm ứng chỉ huỷ được từ màn này. In mẫu 04-TT. Một hoá đơn đầu vào chỉ ghi một lần giữa tạm ứng, hoá đơn mua hàng và lần nhận hàng (`common/purchase-invoice.ts`).
- **Ghi giảm tài sản** (source `ASSET`): thanh lý, nhượng bán TSCĐ (`cash/asset-disposals.ts`): Nợ 214, 811 / Có 211, thu tiền bằng phiếu thu Có 711, thuế Nợ 711 / Có 3331, tiền thu vào mã số 22 của B03; ghi giảm CCDC (`accounting/prepaid-items.ts`): phần chưa phân bổ Nợ chi phí / Có 242; ghi giảm một phần số lượng thì giá trị và số đã phân bổ của phần đó (`PrepaidWriteOff.costOff`, `allocatedOff`) rời khỏi công cụ. Đều huỷ được, lần gần nhất trước. Test: `backend/test/advances.e2e-spec.ts` (database `nt_qa_advances`).
- **Khế ước vay** (`/ke-toan/khe-uoc-vay`, `backend/src/modules/cash/loans.ts`, quy tắc tính lãi ở `accounting/loan.rules.ts`): giải ngân là phiếu thu Có 341, trả nợ là phiếu chi Nợ 341 và phiếu chi Nợ 635; lãi = dư nợ từng ngày × lãi suất / 365 hoặc 360, tính từ lần trả lãi trước. Dư gốc có từ trước khi dùng phần mềm chỉ để theo dõi, số dư 341 nhập ở Số dư đầu kỳ. **Trích lãi cuối tháng** (`POST accounting/loans/accrue`, `accrue/undo`): Nợ 635 / Có 335 (source `LOAN`), làm theo thứ tự tháng, huỷ tháng gần nhất trước; lần trả lãi sau đó ghi thêm Nợ 335 / Có 635 đúng số đã trích nên tháng trả chỉ chịu phần chênh lệch. `Loan.interestDay` là ngày trả lãi hằng tháng, dùng cho dự báo dòng tiền (`interestPlan` ở `cash-forecast.rules.ts`). Test `loans-deferred.e2e-spec.ts`.
- **Doanh thu nhận trước** (`/ke-toan/doanh-thu-nhan-truoc`, `cash/deferred-revenues.ts`): phiếu thu Có 3387 cả thuế, tách thuế Nợ 3387 / Có 3331, mỗi tháng Nợ 3387 / Có 511 (bỏ sót tháng thì lần sau ghi bù, tháng cuối nhận phần lẻ). Không đi qua công nợ khách hàng.
- **Ngân sách** (`/ke-toan/ngan-sach`, `accounting/budget.ts`): dự toán theo tháng cho tài khoản doanh thu, chi phí; tài khoản tổng hợp so với cả tài khoản con; bút toán kết chuyển không tính. Khoản chi vượt luỹ kế năm nay vào Thông báo.
- **Phân tích tài chính** (`/ke-toan/phan-tich-tai-chinh`, `accounting/ratios.rules.ts`): 15 chỉ số từ B01b-DNN và B02-DNN.
- **Công cụ dụng cụ: điều chuyển, kiểm kê** (`/ke-toan/kiem-ke-cong-cu`, `accounting/tool-transfers.ts`, `tool-counts.ts`): cùng màn hình với tài sản cố định, thêm số lượng. Không sinh bút toán. Test `budget-tools.e2e-spec.ts`.
- **Tờ khai hàng nhập khẩu** (`/hoa-don-mua`, thẻ Tờ khai nhập khẩu; `POST /api/purchase-bills/import`, `POST /api/import-declarations/:id/pay`): thuế nhập khẩu chia vào giá nhập của đơn đã nhận (Có 3333), thuế GTGT hàng nhập khẩu Nợ 133 / Có 33312, không thành công nợ nhà cung cấp. Chỉ được khấu trừ sau khi nộp, theo ngày nộp. Thuế tiêu thụ đặc biệt (Có 3332) và bảo vệ môi trường (Có 33381) cũng vào giá nhập và vào giá tính thuế GTGT; `PurchaseBill.taxable` gồm cả ba khoản. Test `import-tax.e2e-spec.ts`. Migration của cả sáu phần: `20261227090000_loans_deferred_budget_import`.
- **Hoá đơn mua bằng ngoại tệ, đổi thẳng hai ngoại tệ:** hoá đơn ở `/hoa-don-mua` chọn được loại tiền và tỷ giá, sổ ghi VND quy đổi, trả bằng quỹ ngoại tệ ở `/ke-toan/ngoai-te` (có chênh lệch tỷ giá, vào đánh giá lại cuối kỳ). Chuyển tiền giữa hai quỹ khác loại tiền: xuất theo tỷ giá ghi sổ, nhận theo giá trị thực tế, chênh lệch vào 515 hoặc 635. Test `fx.e2e-spec.ts`.
- **Link theo dõi đơn, ảnh giao hàng** (`backend/src/modules/delivery/tracking.ts`, `proofs.ts`): khách mở `/theo-doi/<mã>` không cần đăng nhập (`GET /api/tracking/:token`, API công khai), chỉ thấy tiến độ, tên hàng, số lượng; không có giá, công nợ, tên hay địa chỉ người nhận. Nhiều doanh nghiệp thì link kèm `?dn=<mã doanh nghiệp>`. Tạo và thu hồi ở tab Giao hàng của đơn bán. Ảnh (tối đa 6 mỗi đơn mỗi chuyến) thêm ở tab Ảnh giao hàng của chuyến, quyền `trip.deliver`; lưu ở thư mục `proofs/` trên R2, hoặc data URL khi chưa cấu hình R2. Test `delivery.e2e-spec.ts`. Migration của các phần này: `20261228090000_loan_accrual_import_tax_fx_tracking`.
- **Huỷ khấu hao, phân bổ theo tháng:** nút *Huỷ kỳ này* ở Tài sản cố định và Công cụ dụng cụ (`POST accounting/assets/depreciate/undo`, `accounting/prepaid/allocate/undo`), tháng gần nhất trước. Bút toán khấu hao, phân bổ không đảo riêng lẻ ở Sổ nhật ký vì số đã trích sẽ không giảm theo. Trước ngày bắt đầu ghi sổ, khấu hao chỉ cộng vào hao mòn, không sinh bút toán.
- **Dự báo dòng tiền** (`/thu-chi/du-bao`, `backend/src/modules/cash/cash-forecast.ts`, quy tắc thuần ở `cash-forecast.rules.ts`): số dư các quỹ hôm nay, cộng nợ phải thu, trừ nợ phải trả theo ngày đến hạn, cộng trừ khoản dự kiến tự nhập (một lần hoặc hằng tháng). Nợ phải trả quá hạn tính là trả ngay; nợ phải thu quá hạn chỉ tính khi có ngày khách hẹn (Nhắc nợ) hoặc có trong kế hoạch thu nợ. Chỉ đọc, không ghi sổ. `orders=true` tính thêm đơn chưa giao, chưa nhận: đơn bán thu vào ngày khách cần hàng cộng số ngày được nợ, đơn mua coi như nhận hôm nay, tiền trả trước trừ ra.
- **Lắp ráp, tháo dỡ** (`/kho/lap-rap`, `backend/src/modules/inventory/assemblies.ts`, quy tắc chia giá trị ở `assembly.rules.ts`): không cần lệnh sản xuất. Mỗi phiếu `LR…` / `TD…` lập một phiếu xuất và một phiếu nhập kho, chỉ huỷ được từ màn này. Lắp ráp: giá vốn hàng lắp xong bằng tổng giá vốn bộ phận. Tháo dỡ: giá vốn chia theo tỷ lệ nhập tay, để trống thì theo giá vốn hiện có của từng bộ phận. Tính lại giá xuất kho cuối kỳ có tính các phiếu này. Quyền: xem `stock.view`, lập cần cả `stock.import` và `stock.export`, huỷ `stock.cancel`. Test `assembly.e2e-spec.ts`.
- **Xử lý tiếp thừa, thiếu quỹ** (`/thu-chi/kiem-ke-quy`, nút *Xử lý tiếp*; `POST /api/cash-counts/:id/settle`): phần treo ở 1381 thu bồi thường (phiếu thu) hoặc vào 811; phần treo ở 3381 trả lại (phiếu chi) hoặc vào 711. Làm được từng phần, huỷ được từng lần. Test `cash-followup.e2e-spec.ts`.
- **Nâng cấp, đánh giá lại TSCĐ** (`accounting/asset-adjustments.ts`): nâng cấp cộng chi phí vào nguyên giá (Nợ 211 / Có 2411, 2412, 2413, hoặc không ghi bút toán khi hoá đơn mua đã vào thẳng 211); đánh giá lại đổi nguyên giá, hao mòn hoặc số tháng, chênh lệch vào 711 / 811 trừ khi chọn TK khác. Từ tháng điều chỉnh, giá trị còn lại chia đều cho số tháng còn lại. Tháng trước đó phải trích xong. Test `asset-adjust.e2e-spec.ts`.
- **Cảnh báo hoá đơn mua trả tiền mặt** (`accounting/vat-cash.rules.ts`): bảng kê mua vào đánh dấu hoá đơn từ 5 triệu đồng gồm thuế (trước 01/07/2025 là 20 triệu), tính gộp cùng nhà cung cấp trong ngày, mà có phiếu chi tiền mặt đối trừ. Chỉ cảnh báo, không tự loại khỏi số thuế được khấu trừ. Màn lập phiếu chi cũng nhắc.
- **Lưu chuyển tiền tệ gián tiếp** (`GET /api/accounting/cash-flow?method=indirect`, `accounting/cash-flow-indirect.rules.ts`): mã số 01–17 từ lợi nhuận trước thuế; mã số 20 luôn bằng phương pháp trực tiếp. Có trên màn hình, Excel và bản in. Migration của các phần này: `20261230090000_assembly_asset_adjust_count_settle`.
- **Tài khoản kho từng mặt hàng** (`common/stock-account.ts`, `Product.stockAccount`): 152, 153, 155 hoặc 156; để trống thì thành phẩm vào 155, hàng khác vào 156 như trước. Chọn ở form hàng hoá, đổi cần quyền `accounting.manage_account`. Hàng đang có tồn mà đổi thì giá trị tồn chuyển sang tài khoản mới bằng một bút toán ngày hôm nay (source `STOCK_ACCOUNT`, không đảo riêng lẻ). Nên đổi đầu tháng, sau khi tính giá xuất tháng trước. Huỷ chứng từ lập trước ngày đổi thì bút toán đảo về tài khoản cũ.
- **Giá xuất kho nhập trước xuất trước** (`accounting/fifo.rules.ts`, `CostingMethod.NHAP_TRUOC`): chọn ở `/ke-toan/tinh-gia-xuat-kho`, tính theo tháng như bình quân cuối kỳ nhưng phải lần lượt từng tháng vì lớp giá còn lại của tháng trước là đầu vào của tháng sau. Lớp giá tính chung các kho. Trong tháng phiếu kho lấy giá tạm tính.
- **Lô, hạn dùng, serial** (`/kho/lo-han-dung`, `modules/inventory/stock-lots.ts`, quy tắc ở `lot.rules.ts`): bật ở từng mặt hàng (`Product.trackMode`). Mọi phiếu kho đi qua `InventoryService.post` nên đều được ghi lô: hàng ra tự lấy lô hết hạn trước (bỏ lô quá hạn), hàng khách trả lấy lại lô đã xuất; serial, phiếu nhập và kiểm kê thì ghi tay ở *Chờ ghi lô* hoặc ngay trên phiếu. Ghi lô không đổi số tồn, giá vốn, sổ cái; chưa ghi lô không chặn lập phiếu. Thông báo có mục lô quá hạn và lô còn từ 30 ngày trở xuống. Test `stock-options.e2e-spec.ts` (gồm cả hai phần trên).
- **Bán lẻ tại quầy** (`/ban-le`, `backend/src/modules/sales/retail.ts`, quyền `order.retail` và `voucher.create_receipt`): một lần bán lập đơn cho Khách lẻ, xuất kho và thu đủ tiền trong cùng một transaction.
  - **Mã vạch**: `Product.barcode`, không trùng, theo đơn vị tính chính; nhập ở form hàng hoá hoặc cột "Mã vạch" trong Excel. Ô quét ở quầy khớp cả mã theo thứ tự mã vạch, mã hàng, mã đối chiếu; ô tìm hàng ở mọi màn cũng tìm theo mã vạch.
  - **Trả bằng hai cách**: `second { accountId, amount }` trong `POST /api/retail-sales`; lập hai phiếu thu vào hai quỹ, cộng lại đúng bằng đơn. Mã VietQR và tiền thừa tính theo phần chuyển khoản, phần tiền mặt.
  - **Ca bán** (`/ban-le/ca`, `sales/retail-shifts.ts`, `/api/retail-shifts`): mỗi quỹ tiền mặt một ca đang mở. Phải có cuối ca = tiền đầu ca + tiền mặt bán hàng + thu khác − chi khác của quỹ trong ca; phiếu ghi bù cho ngày trước không tính. Kết ca đếm theo mệnh giá, lệch thì phải ghi lý do. Ca không ghi sổ: phần lệch đưa vào sổ bằng biên bản Kiểm kê quỹ. Không mở ca vẫn bán được, đơn không thuộc ca nào.
  - Migration `20270104090000_retail_counter`; test `backend/test/retail.e2e-spec.ts` (database `nt_qa_retail`).
- **Hoá đơn điều chỉnh, thay thế lập trên cổng ngoài** (`/hoa-don-ban`, `modules/einvoice/einvoice-adjust.ts`, quy tắc ở `adjust.rules.ts`): tab *Cần điều chỉnh* liệt kê phiếu trả hàng, giảm giá lập sau hoá đơn, xuất Excel và ghi nhận số; số tiền âm lấy từ phiếu nên bảng kê bán ra khớp thuế phải nộp trên sổ cái. Đơn bán lẻ có hoá đơn gộp lập sau khi khách trả hàng thì đã trừ sẵn, không điều chỉnh nữa. *Thay thế* giữ nguyên số tiền, đổi được người mua; hoá đơn cũ thành `REPLACED`, hoá đơn mới nằm ở kỳ của hoá đơn gốc trên bảng kê (`EInvoice.periodDate`). Phiếu đã có hoá đơn điều chỉnh không huỷ được, hoá đơn đã điều chỉnh không gỡ hay thay thế được, cho đến khi gỡ hoá đơn điều chỉnh. Migration `20270101090000_einvoice_adjust_replace`, test `einvoice-adjust.e2e-spec.ts` (database `nt_qa_adj`).
- **Nhập tồn kho đầu kỳ từ Excel** (`/kho/ton-kho`, nút *Nhập tồn đầu kỳ*; `POST /api/warehouse-vouchers/opening/import`, `modules/inventory/opening-stock.ts`, quy tắc đọc dòng ở `opening-stock.rules.ts`): mỗi dòng một mặt hàng ở một kho, ghi đơn giá vốn hoặc giá trị tồn, nhận ĐVT quy đổi. Xem trước rồi mới lưu, dòng lỗi bị bỏ qua. Mỗi kho được một phiếu nhập kho lý do "Tồn kho đầu kỳ"; mặt hàng đã nhập ở một kho thì phải huỷ phiếu cũ mới nhập lại được, nên chọn nhầm file hai lần không nhân đôi tồn. Phiếu không sinh bút toán: số dư TK 152, 153, 155, 156 nhập ở Số dư đầu kỳ theo tổng giá trị hiện dưới bảng xem trước. Nên ghi ngày trước ngày bắt đầu ghi sổ (màn hình gợi ý sẵn). Quyền: `stock.import` và `stock.import_price`. Test `opening-import.e2e-spec.ts`.
- **Nhập giá vào chính sách giá từ Excel** (`/bang-gia`, nút trên từng dòng; `POST /api/price-lists/:id/import`, quyền `pricelist.manage`): thêm hoặc đổi giá các dòng có trong file, mặt hàng khác giữ nguyên, ô giá trống thì bỏ qua. Bỏ một mặt hàng khỏi bảng vẫn làm ở form.
- **Tìm hàng hoá** (`frontend/src/app/shared/product-search.ts`): không dấu, các từ theo thứ tự nào cũng được, tìm cả mã đối chiếu và tên gọi khác (`Product.aliases`); không có kết quả khớp hẳn thì tìm gần đúng, riêng con số phải đúng. Dùng ở ô chọn hàng, danh mục hàng hoá, tồn kho và Ctrl K.
- **Tham số lương theo kỳ** (`PayrollSettings.effectiveFrom`): mỗi bộ áp dụng từ một kỳ trở đi, kỳ lương lấy bộ gần nhất không sau kỳ đó; bảng đã chốt không đổi. Migration của các phần này: `20261231090000_stock_account_lots_payroll_versions`.
- **Tốc độ khi dữ liệu nhiều:** danh sách đơn, phiếu kho, thu chi lọc và cộng trong cơ sở dữ liệu; công nợ, thông báo, tổng quan giữ kết quả đã tính cho đến khi dữ liệu đổi (`common/snapshot-cache.ts`). Chỉ mục: migration `20261229090000_list_indexes`. Cách đo và kết quả: [`tools/load/README.md`](tools/load/README.md).
- **Kế hoạch thu nợ `KTN…`** (`/cong-no/ke-hoach-thu`, `backend/src/modules/cash/collection-plans.ts`): khách cần thu, số tiền, ngày, người phụ trách; số đã thu tính từ phiếu thu trong khoảng ngày của kế hoạch, lập sau khi đưa khách vào kế hoạch (khoản trả trước đó đã trừ vào nợ). Test: `backend/test/cash-planning.e2e-spec.ts` (database `nt_qa_planning`).
- **Quyền mới:** `accounting.view | manual | reverse | opening | manage_account | payroll`. Dữ liệu danh mục kế toán (quyền, cấp quyền, hệ thống tài khoản, loại thu chi hệ thống) có trong migration `20261116090000_p7_accounting_reference_data` để cơ sở dữ liệu cũ (đã có người dùng, `bootstrap.ts` không seed lại) vẫn dùng được; chạy lại nhiều lần an toàn.
- **Số liệu là hỗ trợ, cần kế toán xác nhận:** tham số lương và bảo hiểm, biểu thuế TNCN, cách xếp tài khoản vào chỉ tiêu lưu chuyển tiền tệ, tách thuế GTGT; chưa gắn chỉ tiêu mẫu 01/GTGT vì mẫu đang đổi.
- Kế hoạch kế toán, so sánh với MISA, tài liệu tính năng, kế hoạch bàn giao và báo giá nằm trong thư mục `docs/` trên máy phát triển (thư mục này nằm trong `.gitignore`, không đưa lên repo công khai; chỉ `docs/atlas/` được theo dõi).

## Chưa làm

- Hoá đơn điện tử phát hành thật: máy chủ mới phát hành được hoá đơn gốc theo đợt giao (chạy với nhà cung cấp giả lập). Giao diện hiện chỉ có **ghi nhận hoá đơn đã lập ngoài** (`/hoa-don-ban`: gốc, gộp theo ngày, điều chỉnh, thay thế). Còn thiếu giao diện cài đặt và phát hành, bộ chuyển đổi cho nhà cung cấp thật (MISA meInvoice…) và tài khoản kết nối.
- Kế toán: giá xuất kho đích danh, hàng ký gửi (cần kế toán chốt cách tính trước).
- Ảnh hàng hoá có thể lưu trên Cloudflare R2 (tuỳ chọn, xem mục Ảnh hàng hoá trên R2); khi chưa cấu hình R2, ảnh và logo vẫn lưu dạng data URL trong cơ sở dữ liệu.
- Dữ liệu giả cho Kế toán: `node tools/seed-demo-accounting.mjs` (backend đang chạy, đã seed + seed demo; chỉ chạy với API localhost). Đi qua API như người dùng thật: bật sổ từ 01/01 năm nay, số dư đầu kỳ, mỗi tháng một đơn nhập có hoá đơn, hai đơn bán (một thu tiền ngay, một công nợ thu tháng sau), thu chi, hoá đơn điện / vận chuyển, lương từ tháng 3, khấu hao 2 TSCĐ, phân bổ 2 khoản trả trước, vài bút toán tay. Không kết chuyển, không đóng sổ, không tính thuế TNDN để bạn tự thử. Sổ đã có bút toán thì từ chối trừ khi thêm `--force`; muốn nạp lại sạch thì `prisma migrate reset` rồi seed + seed demo.
- Dữ liệu demo được sinh bởi `node tools/gen-demo-data.mjs` (ra `backend/prisma/demo-data.json`) và nạp bằng `npm run prisma:seed:demo`; không dùng trên DB thật.
