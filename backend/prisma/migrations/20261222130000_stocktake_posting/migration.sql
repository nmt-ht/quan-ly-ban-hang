-- Kiểm kê kho ghi sổ: bút toán chênh lệch (1381 / 3381) có nguồn riêng; phiếu nhớ bút toán xử lý chênh lệch.
ALTER TYPE "JournalSource" ADD VALUE IF NOT EXISTS 'STOCKTAKE';
ALTER TABLE "WarehouseVoucher" ADD COLUMN "diffResolutionId" TEXT;
ALTER TABLE "WarehouseVoucher" ADD COLUMN "diffResolvedDate" DATE;
ALTER TABLE "WarehouseVoucher" ADD COLUMN "diffResolvedBy" TEXT;
