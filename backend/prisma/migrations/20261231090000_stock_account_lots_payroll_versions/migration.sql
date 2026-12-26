-- CreateEnum
CREATE TYPE "ProductTracking" AS ENUM ('KHONG', 'LO', 'SERIAL');

-- AlterEnum
ALTER TYPE "CostingMethod" ADD VALUE 'NHAP_TRUOC';
ALTER TYPE "JournalSource" ADD VALUE 'STOCK_ACCOUNT';

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "stockAccount" TEXT,
ADD COLUMN     "trackMode" "ProductTracking" NOT NULL DEFAULT 'KHONG',
ADD COLUMN     "trackedFrom" TIMESTAMP(3);

-- AlterTable
CREATE SEQUENCE payrollsettings_id_seq;
ALTER TABLE "PayrollSettings" ADD COLUMN     "effectiveFrom" TEXT NOT NULL DEFAULT '2000-01',
ALTER COLUMN "id" SET DEFAULT nextval('payrollsettings_id_seq');
ALTER SEQUENCE payrollsettings_id_seq OWNED BY "PayrollSettings"."id";
SELECT setval('payrollsettings_id_seq', GREATEST((SELECT COALESCE(MAX("id"), 0) FROM "PayrollSettings"), 1));

-- CreateTable
CREATE TABLE "StockLot" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "lotNo" TEXT NOT NULL,
    "expiryDate" DATE,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockLot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockLotMove" (
    "id" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "voucherLineId" TEXT,
    "warehouseId" TEXT NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockLotMove_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockLot_expiryDate_idx" ON "StockLot"("expiryDate");

-- CreateIndex
CREATE UNIQUE INDEX "StockLot_productId_lotNo_key" ON "StockLot"("productId", "lotNo");

-- CreateIndex
CREATE INDEX "StockLotMove_lotId_idx" ON "StockLotMove"("lotId");

-- CreateIndex
CREATE INDEX "StockLotMove_voucherLineId_idx" ON "StockLotMove"("voucherLineId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollSettings_effectiveFrom_key" ON "PayrollSettings"("effectiveFrom");

-- AddForeignKey
ALTER TABLE "StockLot" ADD CONSTRAINT "StockLot_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLotMove" ADD CONSTRAINT "StockLotMove_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "StockLot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLotMove" ADD CONSTRAINT "StockLotMove_voucherLineId_fkey" FOREIGN KEY ("voucherLineId") REFERENCES "WarehouseVoucherLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLotMove" ADD CONSTRAINT "StockLotMove_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

