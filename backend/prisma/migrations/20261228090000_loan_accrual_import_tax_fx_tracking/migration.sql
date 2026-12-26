-- AlterEnum
ALTER TYPE "JournalSource" ADD VALUE 'LOAN';

-- AlterTable
ALTER TABLE "PurchaseBill" ADD COLUMN     "currency" TEXT,
ADD COLUMN     "envTax" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "envVoucherId" TEXT,
ADD COLUMN     "exchangeRate" DECIMAL(65,30),
ADD COLUMN     "exciseTax" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "exciseVoucherId" TEXT;

-- AlterTable
ALTER TABLE "PurchaseBillLine" ADD COLUMN     "amountFx" DECIMAL(65,30);

-- AlterTable
ALTER TABLE "CashTransfer" ADD COLUMN     "toFxAmount" DECIMAL(65,30);

-- AlterTable
ALTER TABLE "PrepaidWriteOff" ADD COLUMN     "afterPeriod" TEXT,
ADD COLUMN     "allocatedOff" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "costOff" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "quantity" INTEGER;

-- AlterTable
ALTER TABLE "Loan" ADD COLUMN     "interestDay" INTEGER;

-- AlterTable
ALTER TABLE "LoanEntry" ADD COLUMN     "accrued" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "DeliveryProof" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryProof_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderTrackingLink" (
    "orderId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderTrackingLink_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "LoanAccrual" (
    "id" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,

    CONSTRAINT "LoanAccrual_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeliveryProof_tripId_orderId_idx" ON "DeliveryProof"("tripId", "orderId");

-- CreateIndex
CREATE INDEX "DeliveryProof_orderId_idx" ON "DeliveryProof"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderTrackingLink_token_key" ON "OrderTrackingLink"("token");

-- CreateIndex
CREATE UNIQUE INDEX "LoanAccrual_loanId_period_key" ON "LoanAccrual"("loanId", "period");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseBill_exciseVoucherId_key" ON "PurchaseBill"("exciseVoucherId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseBill_envVoucherId_key" ON "PurchaseBill"("envVoucherId");

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_exciseVoucherId_fkey" FOREIGN KEY ("exciseVoucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_envVoucherId_fkey" FOREIGN KEY ("envVoucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryProof" ADD CONSTRAINT "DeliveryProof_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "DeliveryTrip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryProof" ADD CONSTRAINT "DeliveryProof_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTrackingLink" ADD CONSTRAINT "OrderTrackingLink_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SalesOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanAccrual" ADD CONSTRAINT "LoanAccrual_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "Loan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Tài khoản và loại chi mới. Khớp prisma/seed.ts; TK khách đã tự thêm thì giữ nguyên.
INSERT INTO "Account" ("code", "name", "parentCode", "kind", "normalSide", "isDetail", "isSystem")
SELECT v."code", v."name", (SELECT a."code" FROM "Account" a WHERE a."code" = v."parentCode"), 'NO_PHAI_TRA'::"AccountKind", 'CO'::"NormalSide", true, true
FROM (VALUES
  ('335', 'Chi phí phải trả', NULL),
  ('3332', 'Thuế tiêu thụ đặc biệt', '333'),
  ('33381', 'Thuế bảo vệ môi trường', '333')
) AS v("code", "name", "parentCode")
WHERE EXISTS (SELECT 1 FROM "Account")
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "CashCategory" ("code", "name", "kind", "partnerType", "isDefault", "isActive", "isSystem", "sortOrder", "defaultAccountCode")
SELECT v."code", v."name", 'CHI'::"VoucherKind", 'KHAC'::"PartnerType", false, true, true, v."sortOrder", v."account"
FROM (VALUES
  ('CHI_TTDB_NK', 'Nộp thuế tiêu thụ đặc biệt hàng nhập khẩu', 32, '3332'),
  ('CHI_BVMT_NK', 'Nộp thuế bảo vệ môi trường hàng nhập khẩu', 33, '33381')
) AS v("code", "name", "sortOrder", "account")
WHERE EXISTS (SELECT 1 FROM "CashCategory")
  AND NOT EXISTS (SELECT 1 FROM "CashCategory" c WHERE c."kind" = 'CHI'::"VoucherKind" AND lower(c."name") = lower(v."name"))
ON CONFLICT ("code") DO NOTHING;
