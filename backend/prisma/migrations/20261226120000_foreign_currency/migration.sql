-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN     "currency" TEXT,
ADD COLUMN     "exchangeRate" DECIMAL(65,30);

-- AlterTable
ALTER TABLE "PurchaseOrderLine" ADD COLUMN     "unitPriceFx" DECIMAL(65,30);

-- AlterTable
ALTER TABLE "CashAccount" ADD COLUMN     "currency" TEXT,
ADD COLUMN     "fxOpening" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "CashVoucher" ADD COLUMN     "fxAmount" DECIMAL(65,30),
ADD COLUMN     "fxRate" DECIMAL(65,30),
ADD COLUMN     "revaluationId" TEXT;

-- AlterTable
ALTER TABLE "CashTransfer" ADD COLUMN     "difference" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "fxAmount" DECIMAL(65,30);

-- CreateTable
CREATE TABLE "ExchangeRate" (
    "currency" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "rate" DECIMAL(65,30) NOT NULL,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExchangeRate_pkey" PRIMARY KEY ("currency","date")
);

-- CreateTable
CREATE TABLE "FxRevaluation" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "rates" JSONB NOT NULL,
    "gain" DECIMAL(65,30) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMP(3),
    "reversedByName" TEXT,

    CONSTRAINT "FxRevaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FxDifference" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "partnerType" "PartnerType" NOT NULL,
    "partnerId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "fxAmount" DECIMAL(65,30) NOT NULL,
    "bookRate" DECIMAL(65,30) NOT NULL,
    "rate" DECIMAL(65,30) NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "voucherId" TEXT,
    "revaluationId" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FxDifference_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FxRevaluation_date_idx" ON "FxRevaluation"("date");

-- CreateIndex
CREATE UNIQUE INDEX "FxDifference_code_key" ON "FxDifference"("code");

-- CreateIndex
CREATE INDEX "FxDifference_ref_idx" ON "FxDifference"("ref");

-- CreateIndex
CREATE INDEX "FxDifference_partnerId_idx" ON "FxDifference"("partnerId");

-- AddForeignKey
ALTER TABLE "CashVoucher" ADD CONSTRAINT "CashVoucher_revaluationId_fkey" FOREIGN KEY ("revaluationId") REFERENCES "FxRevaluation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FxDifference" ADD CONSTRAINT "FxDifference_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FxDifference" ADD CONSTRAINT "FxDifference_revaluationId_fkey" FOREIGN KEY ("revaluationId") REFERENCES "FxRevaluation"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- TK 413 và hai loại thu chi hệ thống của đánh giá lại ngoại tệ. Khớp prisma/seed.ts.
INSERT INTO "Account" ("code", "name", "kind", "normalSide", "isDetail", "isSystem")
VALUES ('413', 'Chênh lệch tỷ giá hối đoái', 'VON_CSH', 'CO', true, true)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "CashCategory" ("code", "name", "kind", "partnerType", "isDefault", "isActive", "isSystem", "sortOrder", "defaultAccountCode")
SELECT v."code", v."name", v."kind"::"VoucherKind", 'KHAC'::"PartnerType", false, true, true, v."sortOrder", '413'
FROM (VALUES
  ('THU_DGL_NGOAI_TE', 'Đánh giá lại ngoại tệ tăng', 'THU', 23),
  ('CHI_DGL_NGOAI_TE', 'Đánh giá lại ngoại tệ giảm', 'CHI', 24)
) AS v("code", "name", "kind", "sortOrder")
ON CONFLICT ("code") DO NOTHING;
