-- Giá xuất kho bình quân cuối kỳ: chọn cách tính, lưu giá tạm tính lúc lập phiếu và từng lần tính giá theo tháng.
ALTER TYPE "JournalSource" ADD VALUE IF NOT EXISTS 'COSTING';
CREATE TYPE "CostingMethod" AS ENUM ('TUC_THOI', 'CUOI_KY');
ALTER TABLE "CompanyInfo" ADD COLUMN "costingMethod" "CostingMethod" NOT NULL DEFAULT 'TUC_THOI';
ALTER TABLE "WarehouseVoucherLine" ADD COLUMN "provisionalCost" DECIMAL(65,30);
ALTER TABLE "PurchaseCostAllocation" ADD COLUMN "costedValue" DECIMAL(65,30);
CREATE TABLE "CostingRun" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "cogsDelta" DECIMAL(65,30) NOT NULL,
    "details" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMP(3),
    "reversedByName" TEXT,
    CONSTRAINT "CostingRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CostingRun_month_idx" ON "CostingRun"("month");
-- Mỗi tháng tối đa một lần tính còn hiệu lực.
CREATE UNIQUE INDEX "CostingRun_month_live_key" ON "CostingRun"("month") WHERE "reversedAt" IS NULL;
