-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalSource" ADD VALUE 'ADVANCE';
ALTER TYPE "JournalSource" ADD VALUE 'ASSET';

-- AlterEnum
ALTER TYPE "PrepaidStatus" ADD VALUE 'DA_GIAM';

-- CreateTable
CREATE TABLE "Advance" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "employeeId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "dueDate" DATE,
    "voucherId" TEXT NOT NULL,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Advance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdvanceSettlement" (
    "id" TEXT NOT NULL,
    "advanceId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "spent" DECIMAL(65,30) NOT NULL,
    "refund" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "topUp" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "note" TEXT,
    "voucherId" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdvanceSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdvanceSettlementLine" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "accountCode" TEXT NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(65,30) NOT NULL,
    "vatRate" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "vat" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "invoiceSeries" TEXT,
    "invoiceNo" TEXT,
    "invoiceDate" DATE,
    "sellerName" TEXT,
    "sellerTaxCode" TEXT,

    CONSTRAINT "AdvanceSettlementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetDisposal" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "remaining" DECIMAL(65,30) NOT NULL,
    "proceeds" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "vatRate" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "vat" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "buyerName" TEXT,
    "buyerTaxCode" TEXT,
    "invoiceSeries" TEXT,
    "invoiceNo" TEXT,
    "voucherId" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetDisposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrepaidWriteOff" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "accountCode" TEXT NOT NULL,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrepaidWriteOff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Advance_code_key" ON "Advance"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Advance_voucherId_key" ON "Advance"("voucherId");

-- CreateIndex
CREATE INDEX "Advance_employeeId_idx" ON "Advance"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "AdvanceSettlement_voucherId_key" ON "AdvanceSettlement"("voucherId");

-- CreateIndex
CREATE INDEX "AdvanceSettlement_advanceId_idx" ON "AdvanceSettlement"("advanceId");

-- CreateIndex
CREATE INDEX "AdvanceSettlement_date_idx" ON "AdvanceSettlement"("date");

-- CreateIndex
CREATE INDEX "AdvanceSettlementLine_settlementId_idx" ON "AdvanceSettlementLine"("settlementId");

-- CreateIndex
CREATE UNIQUE INDEX "AssetDisposal_voucherId_key" ON "AssetDisposal"("voucherId");

-- CreateIndex
CREATE INDEX "AssetDisposal_assetId_idx" ON "AssetDisposal"("assetId");

-- CreateIndex
CREATE INDEX "AssetDisposal_date_idx" ON "AssetDisposal"("date");

-- CreateIndex
CREATE INDEX "PrepaidWriteOff_itemId_idx" ON "PrepaidWriteOff"("itemId");

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvanceSettlement" ADD CONSTRAINT "AdvanceSettlement_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "Advance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvanceSettlement" ADD CONSTRAINT "AdvanceSettlement_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvanceSettlementLine" ADD CONSTRAINT "AdvanceSettlementLine_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "AdvanceSettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetDisposal" ADD CONSTRAINT "AssetDisposal_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetDisposal" ADD CONSTRAINT "AssetDisposal_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrepaidWriteOff" ADD CONSTRAINT "PrepaidWriteOff_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "PrepaidItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ba loại thu chi hệ thống: tạm ứng, hoàn ứng, thu thanh lý tài sản. Khớp prisma/seed.ts; TK 141, 211, 711, 811 đã có từ các bản trước.
INSERT INTO "CashCategory" ("code", "name", "kind", "partnerType", "isDefault", "isActive", "isSystem", "sortOrder", "defaultAccountCode")
SELECT v."code", v."name", v."kind"::"VoucherKind", 'KHAC'::"PartnerType", false, true, true, v."sortOrder", v."account"
FROM (VALUES
  ('CHI_TAM_UNG', 'Tạm ứng nhân viên', 'CHI', 12, '141'),
  ('THU_HOAN_UNG', 'Hoàn tạm ứng', 'THU', 13, '141'),
  ('THU_THANH_LY', 'Thu thanh lý tài sản cố định', 'THU', 14, '711')
) AS v("code", "name", "kind", "sortOrder", "account")
WHERE NOT EXISTS (SELECT 1 FROM "CashCategory" c WHERE c."kind" = v."kind"::"VoucherKind" AND lower(c."name") = lower(v."name"))
ON CONFLICT ("code") DO NOTHING;
