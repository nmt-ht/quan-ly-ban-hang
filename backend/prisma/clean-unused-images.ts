/**
 * Lists the files in this doanh nghiệp's R2 folder that no product, no delivery photo and no logo points at any more (photo replaced, form closed before
 * saving), and deletes them when asked. Files younger than 7 days are always kept: a form still open may be about to save them.
 *
 *   npm run storage:clean-images            # counts only, deletes nothing
 *   npm run storage:clean-images -- --apply # deletes the listed files; this cannot be undone
 *
 * Needs DATABASE_URL and the R2_* variables. For a platform tenant run it with that tenant's DATABASE_URL and TENANT_CODE=<mã>.
 * A database backup taken before the clean-up may name files deleted here.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { unusedKeys } from '../src/storage/image-data.js';
import { StorageService } from '../src/storage/storage.service.js';

const apply = process.argv.includes('--apply');
const tenant = process.env.TENANT_CODE || 'main';
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const storage = new StorageService();

async function main() {
  if (!storage.enabled) throw new Error('Thiếu cấu hình R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_URL.');
  const files = [...(await storage.list(`${tenant}/products/`)), ...(await storage.list(`${tenant}/logo/`)), ...(await storage.list(`${tenant}/proofs/`))];
  const [images, proofs, company] = await Promise.all([prisma.productImage.findMany({ select: { url: true } }), prisma.deliveryProof.findMany({ where: { NOT: { url: { startsWith: 'data:' } } }, select: { url: true } }), prisma.companyInfo.findUnique({ where: { id: 1 }, select: { logo: true } })]);
  const urls = [...images.map((i) => i.url), ...proofs.map((p) => p.url), company?.logo ?? ''].filter((u) => u.startsWith(`${storage.publicBase}/${tenant}/`));
  const unused = unusedKeys(files, urls, storage.publicBase, new Date());
  const mb = files.filter((f) => unused.includes(f.key)).reduce((s, f) => s + f.size, 0) / 1_048_576;
  console.log(`Thư mục ${tenant}: ${files.length} file, đang dùng ${urls.length}, không còn dùng ${unused.length} (~${mb.toFixed(1)} MB).`);
  if (!unused.length) return;
  // Có file mà không dòng nào trỏ tới: gần như chắc chắn là chạy nhầm database hoặc nhầm TENANT_CODE.
  if (!urls.length) throw new Error('Không sản phẩm nào của database này dùng ảnh trong thư mục trên. Kiểm tra lại DATABASE_URL, R2_PUBLIC_URL và TENANT_CODE; chưa xoá gì.');
  if (!apply) return console.log('Chạy lại với --apply để xoá. Xoá rồi không lấy lại được.');
  await storage.remove(unused);
  console.log(`Đã xoá ${unused.length} file.`);
}

main().catch((e: Error) => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
