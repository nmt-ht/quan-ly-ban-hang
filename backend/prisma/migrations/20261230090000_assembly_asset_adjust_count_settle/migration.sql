-- CreateEnum
CREATE TYPE "AssemblyKind" AS ENUM ('LAP_RAP', 'THAO_DO');

-- CreateEnum
CREATE TYPE "CashCountSettlementKind" AS ENUM ('BOI_THUONG', 'CHI_PHI', 'TRA_LAI', 'THU_NHAP');

-- CreateEnum
CREATE TYPE "AssetAdjustmentKind" AS ENUM ('NANG_CAP', 'DANH_GIA_LAI');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalSource" ADD VALUE 'ASSEMBLY';
ALTER TYPE "JournalSource" ADD VALUE 'CASH_COUNT';

-- AlterTable
ALTER TABLE "WarehouseVoucher" ADD COLUMN     "assemblyId" TEXT;

-- AlterTable
ALTER TABLE "FixedAsset" ADD COLUMN     "depreciationBase" DECIMAL(65,30),
ADD COLUMN     "depreciationMonths" INTEGER;

-- CreateTable
CREATE TABLE "Assembly" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "AssemblyKind" NOT NULL,
    "date" DATE NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "fromWarehouseId" TEXT NOT NULL,
    "toWarehouseId" TEXT NOT NULL,
    "note" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Assembly_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssemblyLine" (
    "id" TEXT NOT NULL,
    "assemblyId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "share" DECIMAL(65,30),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AssemblyLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashCountSettlement" (
    "id" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "kind" "CashCountSettlementKind" NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "personName" TEXT,
    "note" TEXT,
    "voucherId" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashCountSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetAdjustment" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "kind" "AssetAdjustmentKind" NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "fromCost" DECIMAL(65,30) NOT NULL,
    "toCost" DECIMAL(65,30) NOT NULL,
    "fromAccumulated" DECIMAL(65,30) NOT NULL,
    "toAccumulated" DECIMAL(65,30) NOT NULL,
    "fromMonths" INTEGER NOT NULL,
    "toMonths" INTEGER NOT NULL,
    "previousBase" DECIMAL(65,30),
    "previousMonths" INTEGER,
    "counterAccount" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Assembly_code_key" ON "Assembly"("code");

-- CreateIndex
CREATE INDEX "Assembly_date_idx" ON "Assembly"("date");

-- CreateIndex
CREATE INDEX "AssemblyLine_assemblyId_idx" ON "AssemblyLine"("assemblyId");

-- CreateIndex
CREATE UNIQUE INDEX "CashCountSettlement_voucherId_key" ON "CashCountSettlement"("voucherId");

-- CreateIndex
CREATE INDEX "CashCountSettlement_countId_idx" ON "CashCountSettlement"("countId");

-- CreateIndex
CREATE UNIQUE INDEX "AssetAdjustment_code_key" ON "AssetAdjustment"("code");

-- CreateIndex
CREATE INDEX "AssetAdjustment_assetId_idx" ON "AssetAdjustment"("assetId");

-- CreateIndex
CREATE INDEX "WarehouseVoucher_assemblyId_idx" ON "WarehouseVoucher"("assemblyId");

-- AddForeignKey
ALTER TABLE "WarehouseVoucher" ADD CONSTRAINT "WarehouseVoucher_assemblyId_fkey" FOREIGN KEY ("assemblyId") REFERENCES "Assembly"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assembly" ADD CONSTRAINT "Assembly_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assembly" ADD CONSTRAINT "Assembly_fromWarehouseId_fkey" FOREIGN KEY ("fromWarehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assembly" ADD CONSTRAINT "Assembly_toWarehouseId_fkey" FOREIGN KEY ("toWarehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssemblyLine" ADD CONSTRAINT "AssemblyLine_assemblyId_fkey" FOREIGN KEY ("assemblyId") REFERENCES "Assembly"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssemblyLine" ADD CONSTRAINT "AssemblyLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashCountSettlement" ADD CONSTRAINT "CashCountSettlement_countId_fkey" FOREIGN KEY ("countId") REFERENCES "CashCount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashCountSettlement" ADD CONSTRAINT "CashCountSettlement_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetAdjustment" ADD CONSTRAINT "AssetAdjustment_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Dữ liệu nền cho database đang chạy (database mới do prisma/seed.ts tạo).
INSERT INTO "Account" ("code", "name", "parentCode", "kind", "normalSide", "isDetail", "isSystem")
SELECT '241', 'Xây dựng cơ bản dở dang', NULL, 'TAI_SAN'::"AccountKind", 'NO'::"NormalSide", false, true
WHERE EXISTS (SELECT 1 FROM "Account")
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "Account" ("code", "name", "parentCode", "kind", "normalSide", "isDetail", "isSystem")
SELECT v."code", v."name", '241', 'TAI_SAN'::"AccountKind", 'NO'::"NormalSide", true, true
FROM (VALUES ('2411', 'Mua sắm TSCĐ'), ('2412', 'Xây dựng cơ bản'), ('2413', 'Sửa chữa lớn TSCĐ')) AS v("code", "name")
WHERE EXISTS (SELECT 1 FROM "Account" WHERE "code" = '241')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "CashCategory" ("code", "name", "kind", "partnerType", "isDefault", "isActive", "isSystem", "sortOrder", "defaultAccountCode")
SELECT v."code", v."name", v."kind"::"VoucherKind", 'KHAC'::"PartnerType", false, true, true, v."sortOrder", v."account"
FROM (VALUES
  ('THU_BOI_THUONG_QUY', 'Thu bồi thường thiếu quỹ', 'THU', 34, '1381'),
  ('CHI_TRA_THUA_QUY', 'Trả lại tiền thừa quỹ', 'CHI', 35, '3381')
) AS v("code", "name", "kind", "sortOrder", "account")
WHERE EXISTS (SELECT 1 FROM "CashCategory")
  AND NOT EXISTS (SELECT 1 FROM "CashCategory" c WHERE c."kind" = v."kind"::"VoucherKind" AND lower(c."name") = lower(v."name"))
ON CONFLICT ("code") DO NOTHING;
