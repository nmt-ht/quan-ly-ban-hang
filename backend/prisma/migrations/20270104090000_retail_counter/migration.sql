-- Đợt 13: bán lẻ tại quầy. Mã vạch của hàng hoá và ca bán tại quầy; chỉ thêm cột trống và bảng mới.
ALTER TABLE "Product" ADD COLUMN "barcode" TEXT;
CREATE UNIQUE INDEX "Product_barcode_key" ON "Product"("barcode");

CREATE TABLE "RetailShift" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openedById" TEXT NOT NULL,
    "openedByName" TEXT NOT NULL,
    "openingAmount" DECIMAL(65,30) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedByName" TEXT,
    "salesAmount" DECIMAL(65,30),
    "otherIn" DECIMAL(65,30),
    "otherOut" DECIMAL(65,30),
    "expectedAmount" DECIMAL(65,30),
    "countedAmount" DECIMAL(65,30),
    "difference" DECIMAL(65,30),
    "denominations" JSONB,
    "note" TEXT,

    CONSTRAINT "RetailShift_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RetailShift_code_key" ON "RetailShift"("code");
CREATE INDEX "RetailShift_openedAt_idx" ON "RetailShift"("openedAt");
-- Mỗi quỹ tiền mặt chỉ có một ca đang mở.
CREATE UNIQUE INDEX "RetailShift_open_account_key" ON "RetailShift"("accountId") WHERE "closedAt" IS NULL;
ALTER TABLE "RetailShift" ADD CONSTRAINT "RetailShift_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CashAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SalesOrder" ADD COLUMN "retailShiftId" TEXT;
CREATE INDEX "SalesOrder_retailShiftId_idx" ON "SalesOrder"("retailShiftId");
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_retailShiftId_fkey" FOREIGN KEY ("retailShiftId") REFERENCES "RetailShift"("id") ON DELETE SET NULL ON UPDATE CASCADE;
