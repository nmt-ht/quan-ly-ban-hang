// Kiểm thử tải: tạo dữ liệu lớn trong một database TẠM rồi đo thời gian các màn hình chính.
//
//   node tools/load/load-test.mjs data                       tạo khoảng 50.000 chứng từ trong database của DATABASE_URL
//   node tools/load/load-test.mjs run --users 20 --seconds 30   đo từng API, rồi giả lập nhiều người dùng cùng lúc
//
// Chỉ chạy với máy chủ PostgreSQL và API trên máy này, và database có chữ "load" trong tên: lệnh `data` ghi thẳng vào bảng.
// Cách chuẩn bị database và đọc kết quả: README.md cùng thư mục.
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
const [command, ...rest] = process.argv.slice(2);
const option = (name, fallback) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : fallback; };
const stop = (text) => { console.error(text); process.exit(1); };

async function data() {
  const require = createRequire(new URL('../../backend/package.json', import.meta.url));
  const url = new URL(process.env.DATABASE_URL ?? stop('Đặt DATABASE_URL tới database tạm.'));
  if (!LOCAL.includes(url.hostname) || !/load/i.test(url.pathname)) stop('Chỉ ghi vào database trên máy này, tên có chữ "load".');
  const orders = Number(option('orders', '15000'));
  const db = new (require('pg').Client)({ connectionString: url.toString() });
  await db.connect();
  const one = async (sql) => (await db.query(sql)).rows[0] ?? stop(`Thiếu dữ liệu nền: ${sql}`);
  if ((await db.query(`SELECT 1 FROM "Customer" WHERE id = 'lt-c1'`)).rowCount) stop('Database này đã có dữ liệu kiểm thử tải.');
  const user = (await one(`SELECT id FROM "User" ORDER BY "createdAt" LIMIT 1`)).id;
  const wh = (await one(`SELECT id FROM "Warehouse" ORDER BY code LIMIT 1`)).id;
  const cash = (await one(`SELECT id FROM "CashAccount" WHERE type = 'TIEN_MAT' ORDER BY id LIMIT 1`)).id;
  const receipt = (await one(`SELECT name FROM "CashCategory" WHERE kind = 'THU' AND "partnerType" = 'KHACH_HANG' ORDER BY name LIMIT 1`)).name;
  // Đơn thứ i: rải đều ba năm, đơn sau ngày sau; mỗi đơn hai dòng hàng, giao một lần, thu đủ trừ mỗi đơn thứ mười.
  const day = `(current_date - ((${orders} - i) * 1095 / ${orders})::int)`;
  const start = `date_trunc('year', now())::date`;
  const run = async (label, sql) => { const t = performance.now(); const r = await db.query(sql); console.log(`${label.padEnd(26)} ${String(r.rowCount).padStart(7)} dòng  ${Math.round(performance.now() - t)} ms`); };
  await db.query('BEGIN');
  await db.query(`UPDATE "CompanyInfo" SET "ledgerStartDate" = ${start} WHERE id = 1`);
  await run('Khách hàng', `INSERT INTO "Customer" (id, code, name, phone, "creditDays") SELECT 'lt-c'||i, 'KHLT'||lpad(i::text,5,'0'), 'Khách kiểm thử '||i, '09'||lpad(i::text,8,'0'), (i % 4) * 15 FROM generate_series(1,500) i`);
  await run('Hàng hoá', `INSERT INTO "Product" (id, code, name, type, "baseUnit", "retailPrice", "wholesalePrice", "dropshipPrice", "avgCost", "vatRate") SELECT 'lt-p'||i, 'VTLT'||lpad(i::text,5,'0'), 'Hàng kiểm thử '||i, 'VAT_TU', 'Cái', 100000, 90000, 95000, 60000, 10 FROM generate_series(1,1000) i`);
  await run('Tồn kho', `INSERT INTO "StockLevel" ("productId", "warehouseId", quantity) SELECT 'lt-p'||i, '${wh}', 100 FROM generate_series(1,1000) i`);
  await run('Đơn bán', `INSERT INTO "SalesOrder" (id, code, "customerId", "orderDate", "neededByDate", "deliveredDate", status, "createdById", "createdAt") SELECT 'lt-o'||i, 'DHLT'||lpad(i::text,6,'0'), 'lt-c'||(i % 500 + 1), ${day}, ${day}, ${day}, 'HOAN_THANH', '${user}', ${day} FROM generate_series(1,${orders}) i`);
  await run('Dòng đơn bán', `INSERT INTO "SalesOrderLine" (id, "orderId", "productId", unit, quantity, "receivedQuantity", "unitPrice", "vatRate", "warehouseId", "sortOrder") SELECT 'lt-ol'||i||'-'||k, 'lt-o'||i, 'lt-p'||((i * 7 + k * 13) % 1000 + 1), 'Cái', 2, 2, 100000, 10, '${wh}', k FROM generate_series(1,${orders}) i, generate_series(0,1) k`);
  await run('Đợt giao', `INSERT INTO "SalesOrderDelivery" (id, "orderId", date, amount, "createdAt") SELECT 'lt-d'||i, 'lt-o'||i, ${day}, 440000, ${day} FROM generate_series(1,${orders}) i`);
  await run('Dòng đợt giao', `INSERT INTO "SalesOrderDeliveryLine" (id, "deliveryId", "orderLineId", quantity) SELECT 'lt-dl'||i||'-'||k, 'lt-d'||i, 'lt-ol'||i||'-'||k, 2 FROM generate_series(1,${orders}) i, generate_series(0,1) k`);
  await run('Phiếu xuất kho', `INSERT INTO "WarehouseVoucher" (id, code, type, date, "warehouseId", reason, "salesOrderId", "createdById", "createdAt") SELECT 'lt-x'||i, 'PXLT'||lpad(i::text,6,'0'), 'XUAT', ${day}, '${wh}', 'Xuất bán', 'lt-o'||i, '${user}', ${day} FROM generate_series(1,${orders}) i`);
  await run('Dòng phiếu xuất', `INSERT INTO "WarehouseVoucherLine" (id, "voucherId", "productId", quantity, delta, "unitCost", "sortOrder") SELECT 'lt-xl'||i||'-'||k, 'lt-x'||i, 'lt-p'||((i * 7 + k * 13) % 1000 + 1), 2, 2, 60000, k FROM generate_series(1,${orders}) i, generate_series(0,1) k`);
  await run('Phiếu nhập kho', `INSERT INTO "WarehouseVoucher" (id, code, type, date, "warehouseId", reason, "createdById", "createdAt") SELECT 'lt-n'||i, 'PNLT'||lpad(i::text,6,'0'), 'NHAP', current_date - ((${orders} / 3 - i) * 1095 / (${orders} / 3))::int, '${wh}', 'Nhập mua', '${user}', current_date FROM generate_series(1,${orders} / 3) i`);
  await run('Dòng phiếu nhập', `INSERT INTO "WarehouseVoucherLine" (id, "voucherId", "productId", quantity, delta, "unitPrice", "unitCost") SELECT 'lt-nl'||i, 'lt-n'||i, 'lt-p'||(i % 1000 + 1), 32, 32, 60000, 60000 FROM generate_series(1,${orders} / 3) i`);
  await run('Phiếu thu', `INSERT INTO "CashVoucher" (id, code, date, kind, category, "partnerType", "customerId", "accountId", amount, description, "createdById", "createdAt") SELECT 'lt-t'||i, 'PTLT'||lpad(i::text,6,'0'), ${day}, 'THU', $c$${receipt}$c$, 'KHACH_HANG', 'lt-c'||(i % 500 + 1), '${cash}', 440000, 'Thu tiền DHLT'||lpad(i::text,6,'0'), '${user}', ${day} FROM generate_series(1,${orders}) i WHERE i % 10 <> 0`);
  await run('Đối trừ', `INSERT INTO "CashAllocation" (id, "voucherId", ref, amount) SELECT 'lt-a'||i, 'lt-t'||i, 'DHLT'||lpad(i::text,6,'0'), 440000 FROM generate_series(1,${orders}) i WHERE i % 10 <> 0`);
  const entry = (prefix, source, ref, target, where) => `INSERT INTO "JournalEntry" (id, code, date, description, source, "refType", "refId", "createdById") SELECT '${prefix}'||i, 'BTLT${prefix.slice(-1)}'||lpad(i::text,6,'0'), ${day}, 'Kiểm thử', '${source}', '${ref}', '${target}'||i, '${user}' FROM generate_series(1,${orders}) i WHERE ${day} >= ${start} ${where}`;
  await run('Bút toán giao hàng', entry('lt-jd', 'SALES_DELIVERY', 'SalesOrderDelivery', 'lt-d', ''));
  await run('Bút toán thu tiền', entry('lt-jt', 'CASH_VOUCHER', 'CashVoucher', 'lt-t', 'AND i % 10 <> 0'));
  const lines = (prefix, rows) => `INSERT INTO "JournalLine" (id, "entryId", "accountCode", debit, credit, "partnerType", "customerId") SELECT e.id||'-'||v.n, e.id, v.a, v.d, v.c, CASE WHEN v.a = '131' THEN 'KHACH_HANG'::"PartnerType" END, CASE WHEN v.a = '131' THEN 'lt-c'||(substr(e.id, 6)::int % 500 + 1) END FROM "JournalEntry" e, (VALUES ${rows}) v(n, a, d, c) WHERE e.id LIKE '${prefix}%'`;
  await run('Dòng bút toán giao hàng', lines('lt-jd', `(1,'131',440000,0),(2,'511',0,400000),(3,'3331',0,40000),(4,'632',240000,0),(5,'156',0,240000)`));
  await run('Dòng bút toán thu tiền', lines('lt-jt', `(1,'111',440000,0),(2,'131',0,440000)`));
  await db.query('COMMIT');
  await db.query('ANALYZE');
  await db.end();
}

/** Lập một phiếu thu 1.000 đ của khách kiểm thử. */
async function writer(base, headers) {
  const read = async (path) => (await fetch(`${base}/api${path}`, { headers })).json();
  const account = (await read('/cash-accounts')).find((a) => a.type === 'TIEN_MAT'), category = (await read('/cash-categories')).find((c) => c.kind === 'THU' && c.partnerType === 'KHACH_HANG' && !c.systemKey);
  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  return async () => {
    const r = await fetch(`${base}/api/cash-vouchers`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'THU', date: today, category: category.name, partnerType: 'KHACH_HANG', partnerId: 'lt-c1', accountId: account.id, amount: 1000, description: 'Kiểm thử tải' }) });
    if (!r.ok) stop(`Lập phiếu thu lỗi ${r.status}: ${await r.text()}`);
  };
}

async function run() {
  const base = option('url', 'http://localhost:3000');
  if (!LOCAL.includes(new URL(base).hostname)) stop('Chỉ đo API trên máy này.');
  const email = option('email', 'quan.ly@ninhtrang.local'), password = process.env.LOAD_PASSWORD ?? stop('Đặt LOAD_PASSWORD (mật khẩu tài khoản demo).');
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!login.ok) stop(`Đăng nhập lỗi ${login.status}: ${await login.text()}`);
  const body = await login.json(), token = body.accessToken ?? body.token ?? body.access_token;
  const year = new Date().getFullYear(), month = `${year}-${String(new Date().getMonth() + 1).padStart(2, '0')}`, range = `from=${year}-01-01&to=${year}-12-31`;
  // Trọng số: số lần màn hình đó được mở so với các màn hình khác khi giả lập nhiều người.
  const screens = [
    ['Danh sách đơn bán', '/sales-orders/page?pageSize=20', 6], ['Tìm đơn bán', '/sales-orders/page?pageSize=20&q=dhlt0123', 3], ['Đơn bán 90 ngày (lúc đăng nhập)', '/sales-orders?recentDays=90', 1],
    ['Một đơn bán', '/sales-orders?codes=DHLT000123', 6], ['Danh sách phiếu kho', '/warehouse-vouchers/page?pageSize=20', 4], ['Phiếu kho 90 ngày (lúc đăng nhập)', '/warehouse-vouchers?recentDays=90', 1],
    ['Danh sách thu chi', '/cash-vouchers/page?pageSize=20', 4], ['Thu chi trong tháng', `/cash-vouchers/page?pageSize=20&from=${month}-01`, 4], ['Công nợ phải thu', '/receivables', 3], ['Tồn kho', '/stock-levels', 3], ['Thông báo', '/alerts', 4],
    ['Tổng quan', `/dashboard?${range}`, 3], ['Cân đối phát sinh', `/accounting/trial-balance?period=${year}`, 1], ['Kết quả kinh doanh', `/accounting/statements/income-statement?${range}`, 1],
    ['Sổ chi tiết 131', `/accounting/books/account?code=131&${range}`, 1], ['Sổ vật tư', `/accounting/stock-book?${range}`, 1], ['Lưu chuyển tiền tệ', `/accounting/cash-flow?${range}`, 1], ['Dự báo dòng tiền', '/cash-forecast', 1],
  ];
  const users = Number(option('users', '20'));
  const headers = { Authorization: `Bearer ${token}` };
  const get = async (path) => { const t = performance.now(); const r = await fetch(`${base}/api${path}`, { headers }); const size = (await r.arrayBuffer()).byteLength; return { ms: performance.now() - t, status: r.status, size }; };
  const at = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? 0;
  const write = await writer(base, headers);
  const single = option('single', 'yes') === 'yes';
  if (single) console.log('Một người dùng, lần đầu sau khi dữ liệu vừa thay đổi (trung vị của 2 lần đo)');
  for (const [name, path] of single ? screens : []) {
    const r = [];
    for (let n = 0; n < 2; n++) { await write(); r.push(await get(path)); }
    console.log(`${name.padEnd(36)} ${String(Math.round(at(r.map((x) => x.ms), 0.5))).padStart(6)} ms  ${String(Math.round(r[0].size / 1024)).padStart(6)} KB${r[0].status === 200 ? '' : `  LỖI ${r[0].status}`}`);
  }
  const think = Number(option('think', '5')), until = performance.now() + Number(option('seconds', '30')) * 1000;
  const bag = screens.flatMap((s) => Array(s[2]).fill(s)), seen = new Map(screens.map((s) => [s[0], []]));
  let failed = 0, written = 0;
  // Cứ 5 giây có một người lập phiếu thu: kết quả tính sẵn phải tính lại như lúc dùng thật.
  const writing = (async () => { while (performance.now() < until) { await write(); written++; await new Promise((ok) => setTimeout(ok, 5000)); } })();
  await Promise.all(Array.from({ length: users }, async (_, u) => {
    await new Promise((ok) => setTimeout(ok, (u / users) * think * 1000)); // không ai bấm cùng một lúc
    for (let n = u * 7; performance.now() < until; n += 11) {
      const [name, path] = bag[n % bag.length], r = await get(path);
      if (r.status === 200) seen.get(name).push(r.ms); else failed++;
      await new Promise((ok) => setTimeout(ok, think * (600 + (n % 5) * 200))); // đọc màn hình: 0,6–1,4 lần thời gian chọn
    }
  }));
  await writing;
  const all = [...seen.values()].flat();
  console.log(`\n${users} người dùng cùng lúc, mỗi người mở một màn hình khoảng ${think} giây một lần: ${all.length} lượt mở, ${failed} lỗi, ${written} phiếu mới · một nửa xong trong ${Math.round(at(all, 0.5))} ms, 95% trong ${Math.round(at(all, 0.95))} ms`);
  for (const [name, ms] of [...seen].sort((a, b) => at(b[1], 0.95) - at(a[1], 0.95)).slice(0, 8)) if (ms.length) console.log(`${name.padEnd(36)} 95%: ${String(Math.round(at(ms, 0.95))).padStart(6)} ms  (${ms.length} lượt)`);
}

if (command === 'data') await data();
else if (command === 'run') await run();
else stop('Dùng: load-test.mjs data | run');
