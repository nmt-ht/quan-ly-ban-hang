-- Đợt 9: ghi nhận hoá đơn điều chỉnh (phiếu trả hàng, phiếu giảm giá) và hoá đơn thay thế lập trên cổng của nhà cung cấp.
-- Chỉ thêm cột có thể trống: dữ liệu và số liệu đang có không đổi.
ALTER TABLE "EInvoice" ADD COLUMN "allowanceId" TEXT;
ALTER TABLE "EInvoice" ADD COLUMN "originalBatchId" TEXT;
ALTER TABLE "EInvoice" ADD COLUMN "periodDate" DATE;
ALTER TABLE "SalesReturnLine" ADD COLUMN "taxable" DECIMAL(65,30);

ALTER TABLE "EInvoice" ADD CONSTRAINT "EInvoice_allowanceId_fkey" FOREIGN KEY ("allowanceId") REFERENCES "SalesAllowance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EInvoice" ADD CONSTRAINT "EInvoice_originalBatchId_fkey" FOREIGN KEY ("originalBatchId") REFERENCES "EInvoiceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "EInvoice_periodDate_idx" ON "EInvoice"("periodDate");

-- Mỗi phiếu giảm giá một hoá đơn điều chỉnh còn hiệu lực; mỗi hoá đơn một hoá đơn thay thế còn hiệu lực.
CREATE UNIQUE INDEX "EInvoice_live_allowance_key" ON "EInvoice"("allowanceId")
  WHERE "kind" = 'ADJUST' AND "allowanceId" IS NOT NULL AND "status" NOT IN ('FAILED', 'VOID');
CREATE UNIQUE INDEX "EInvoice_live_replace_key" ON "EInvoice"("originalId")
  WHERE "kind" = 'REPLACE' AND "originalId" IS NOT NULL AND "status" NOT IN ('FAILED', 'VOID');
