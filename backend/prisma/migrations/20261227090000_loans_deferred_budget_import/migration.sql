-- CreateEnum
CREATE TYPE "LoanEntryKind" AS ENUM ('GIAI_NGAN', 'TRA_NO');

-- CreateEnum
CREATE TYPE "DeferredStatus" AS ENUM ('DANG_PHAN_BO', 'HET_PHAN_BO', 'KET_THUC');

-- AlterEnum
ALTER TYPE "JournalSource" ADD VALUE 'DEFERRED';

-- AlterTable
ALTER TABLE "PurchaseBill" ADD COLUMN     "customsValue" DECIMAL(65,30),
ADD COLUMN     "dutyVoucherId" TEXT,
ADD COLUMN     "importVatRate" DECIMAL(65,30),
ADD COLUMN     "isImport" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "vatVoucherId" TEXT;

-- AlterTable
ALTER TABLE "PrepaidItem" ADD COLUMN     "department" TEXT,
ADD COLUMN     "quantity" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ToolTransfer" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "fromDepartment" TEXT,
    "toDepartment" TEXT NOT NULL,
    "fromAccount" TEXT NOT NULL,
    "toAccount" TEXT NOT NULL,
    "reason" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolCount" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "members" TEXT,
    "note" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolCountLine" (
    "id" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "itemId" TEXT,
    "name" TEXT NOT NULL,
    "department" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "actualQuantity" INTEGER NOT NULL DEFAULT 0,
    "cost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "accumulated" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "condition" "AssetCondition" NOT NULL,
    "note" TEXT,

    CONSTRAINT "ToolCountLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Loan" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "lender" TEXT NOT NULL,
    "contractNo" TEXT,
    "startDate" DATE NOT NULL,
    "dueDate" DATE NOT NULL,
    "limitAmount" DECIMAL(65,30) NOT NULL,
    "openingPrincipal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "openingDate" DATE,
    "annualRate" DECIMAL(65,30) NOT NULL,
    "dayBasis" INTEGER NOT NULL DEFAULT 365,
    "note" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Loan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoanEntry" (
    "id" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "kind" "LoanEntryKind" NOT NULL,
    "date" DATE NOT NULL,
    "principal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "interest" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "interestTo" DATE,
    "note" TEXT,
    "voucherId" TEXT,
    "interestVoucherId" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoanEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeferredRevenue" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "vatRate" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "vat" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "startPeriod" TEXT NOT NULL,
    "months" INTEGER NOT NULL,
    "revenueAccount" TEXT NOT NULL DEFAULT '511',
    "recognized" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "status" "DeferredStatus" NOT NULL DEFAULT 'DANG_PHAN_BO',
    "invoiceSeries" TEXT,
    "invoiceNo" TEXT,
    "voucherId" TEXT NOT NULL,
    "endDate" DATE,
    "endReason" TEXT,
    "endAmount" DECIMAL(65,30),
    "endVat" DECIMAL(65,30),
    "endInvoiceNo" TEXT,
    "refundVoucherId" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeferredRevenue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeferredRevenueEntry" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,

    CONSTRAINT "DeferredRevenueEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetLine" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "accountCode" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,

    CONSTRAINT "BudgetLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ToolTransfer_code_key" ON "ToolTransfer"("code");

-- CreateIndex
CREATE INDEX "ToolTransfer_itemId_idx" ON "ToolTransfer"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ToolCount_code_key" ON "ToolCount"("code");

-- CreateIndex
CREATE INDEX "ToolCountLine_countId_idx" ON "ToolCountLine"("countId");

-- CreateIndex
CREATE INDEX "ToolCountLine_itemId_idx" ON "ToolCountLine"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "Loan_code_key" ON "Loan"("code");

-- CreateIndex
CREATE UNIQUE INDEX "LoanEntry_voucherId_key" ON "LoanEntry"("voucherId");

-- CreateIndex
CREATE UNIQUE INDEX "LoanEntry_interestVoucherId_key" ON "LoanEntry"("interestVoucherId");

-- CreateIndex
CREATE INDEX "LoanEntry_loanId_idx" ON "LoanEntry"("loanId");

-- CreateIndex
CREATE INDEX "LoanEntry_date_idx" ON "LoanEntry"("date");

-- CreateIndex
CREATE UNIQUE INDEX "DeferredRevenue_code_key" ON "DeferredRevenue"("code");

-- CreateIndex
CREATE UNIQUE INDEX "DeferredRevenue_voucherId_key" ON "DeferredRevenue"("voucherId");

-- CreateIndex
CREATE UNIQUE INDEX "DeferredRevenue_refundVoucherId_key" ON "DeferredRevenue"("refundVoucherId");

-- CreateIndex
CREATE INDEX "DeferredRevenue_customerId_idx" ON "DeferredRevenue"("customerId");

-- CreateIndex
CREATE INDEX "DeferredRevenue_date_idx" ON "DeferredRevenue"("date");

-- CreateIndex
CREATE UNIQUE INDEX "DeferredRevenueEntry_itemId_period_key" ON "DeferredRevenueEntry"("itemId", "period");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetLine_year_accountCode_month_key" ON "BudgetLine"("year", "accountCode", "month");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseBill_dutyVoucherId_key" ON "PurchaseBill"("dutyVoucherId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseBill_vatVoucherId_key" ON "PurchaseBill"("vatVoucherId");

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_dutyVoucherId_fkey" FOREIGN KEY ("dutyVoucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_vatVoucherId_fkey" FOREIGN KEY ("vatVoucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolTransfer" ADD CONSTRAINT "ToolTransfer_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "PrepaidItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolCountLine" ADD CONSTRAINT "ToolCountLine_countId_fkey" FOREIGN KEY ("countId") REFERENCES "ToolCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolCountLine" ADD CONSTRAINT "ToolCountLine_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "PrepaidItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanEntry" ADD CONSTRAINT "LoanEntry_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "Loan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanEntry" ADD CONSTRAINT "LoanEntry_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanEntry" ADD CONSTRAINT "LoanEntry_interestVoucherId_fkey" FOREIGN KEY ("interestVoucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeferredRevenue" ADD CONSTRAINT "DeferredRevenue_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeferredRevenue" ADD CONSTRAINT "DeferredRevenue_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeferredRevenue" ADD CONSTRAINT "DeferredRevenue_refundVoucherId_fkey" FOREIGN KEY ("refundVoucherId") REFERENCES "CashVoucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeferredRevenueEntry" ADD CONSTRAINT "DeferredRevenueEntry_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "DeferredRevenue"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tài khoản mới của vay vốn, doanh thu nhận trước và hàng nhập khẩu. Khớp prisma/seed.ts; TK khách đã tự thêm thì giữ nguyên.
INSERT INTO "Account" ("code", "name", "parentCode", "kind", "normalSide", "isDetail", "isSystem")
SELECT v."code", v."name", (SELECT a."code" FROM "Account" a WHERE a."code" = v."parentCode"), 'NO_PHAI_TRA'::"AccountKind", 'CO'::"NormalSide", true, true
FROM (VALUES
  ('341', 'Vay và nợ thuê tài chính', NULL),
  ('3387', 'Doanh thu chưa thực hiện', '338'),
  ('3333', 'Thuế xuất, nhập khẩu', '333'),
  ('33312', 'Thuế GTGT hàng nhập khẩu', '333')
) AS v("code", "name", "parentCode")
WHERE EXISTS (SELECT 1 FROM "Account")
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "CashCategory" ("code", "name", "kind", "partnerType", "isDefault", "isActive", "isSystem", "sortOrder", "defaultAccountCode")
SELECT v."code", v."name", v."kind"::"VoucherKind", 'KHAC'::"PartnerType", false, true, true, v."sortOrder", v."account"
FROM (VALUES
  ('THU_VAY', 'Nhận tiền vay', 'THU', 25, '341'),
  ('CHI_TRA_GOC', 'Trả nợ gốc vay', 'CHI', 26, '341'),
  ('CHI_LAI_VAY', 'Trả lãi vay', 'CHI', 27, '635'),
  ('THU_NHAN_TRUOC', 'Thu doanh thu nhận trước', 'THU', 28, '3387'),
  ('CHI_NHAN_TRUOC', 'Hoàn doanh thu nhận trước', 'CHI', 29, '3387'),
  ('CHI_THUE_NK', 'Nộp thuế nhập khẩu', 'CHI', 30, '3333'),
  ('CHI_GTGT_NK', 'Nộp thuế GTGT hàng nhập khẩu', 'CHI', 31, '33312')
) AS v("code", "name", "kind", "sortOrder", "account")
WHERE EXISTS (SELECT 1 FROM "CashCategory")
  AND NOT EXISTS (SELECT 1 FROM "CashCategory" c WHERE c."kind" = v."kind"::"VoucherKind" AND lower(c."name") = lower(v."name"))
ON CONFLICT ("code") DO NOTHING;
