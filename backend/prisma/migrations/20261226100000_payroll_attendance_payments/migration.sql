-- CreateEnum
CREATE TYPE "PayType" AS ENUM ('THANG', 'KHOAN');

-- CreateEnum
CREATE TYPE "PayrollTaxMode" AS ENUM ('LUY_TIEN', 'KHAU_TRU');

-- CreateEnum
CREATE TYPE "OvertimeTax" AS ENUM ('MIEN_TOAN_BO', 'MIEN_PHAN_VUOT', 'TINH_THUE');

-- CreateEnum
CREATE TYPE "PayrollPaymentKind" AS ENUM ('LUONG', 'BAO_HIEM', 'THUE_TNCN');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "bankAccount" TEXT,
ADD COLUMN     "bankName" TEXT,
ADD COLUMN     "payType" "PayType" NOT NULL DEFAULT 'THANG',
ADD COLUMN     "taxCode" TEXT,
ADD COLUMN     "taxMode" "PayrollTaxMode" NOT NULL DEFAULT 'LUY_TIEN';

-- AlterTable
ALTER TABLE "PayrollSettings" ADD COLUMN     "flatTaxRate" DECIMAL(65,30) NOT NULL DEFAULT 10,
ADD COLUMN     "flatTaxThreshold" DECIMAL(65,30) NOT NULL DEFAULT 2000000,
ADD COLUMN     "hoursPerDay" DECIMAL(65,30) NOT NULL DEFAULT 8,
ADD COLUMN     "overtimeTax" "OvertimeTax" NOT NULL DEFAULT 'MIEN_TOAN_BO',
ADD COLUMN     "prorateAllowance" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "PayrollLine" ADD COLUMN     "allowance" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "deduction" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "overtime" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "paidDays" DECIMAL(65,30),
ADD COLUMN     "piecework" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "taxExempt" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "taxMode" "PayrollTaxMode" NOT NULL DEFAULT 'LUY_TIEN',
ADD COLUMN     "timePay" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Timesheet" (
    "period" TEXT NOT NULL,
    "standardDays" DECIMAL(65,30) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT NOT NULL,

    CONSTRAINT "Timesheet_pkey" PRIMARY KEY ("period")
);

-- CreateTable
CREATE TABLE "TimesheetLine" (
    "id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "marks" JSONB NOT NULL,
    "otWeekday" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "otWeekend" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "otHoliday" DECIMAL(65,30) NOT NULL DEFAULT 0,

    CONSTRAINT "TimesheetLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PieceworkEntry" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "employeeId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "unitPrice" DECIMAL(65,30) NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "productionOrderId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PieceworkEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollPayment" (
    "id" TEXT NOT NULL,
    "kind" "PayrollPaymentKind" NOT NULL,
    "period" TEXT,
    "runId" TEXT,
    "date" DATE NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "bhxh" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "bhyt" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "bhtn" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "kpcd" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "voucherId" TEXT NOT NULL,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollPaymentLine" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,

    CONSTRAINT "PayrollPaymentLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TimesheetLine_period_employeeId_key" ON "TimesheetLine"("period", "employeeId");

-- CreateIndex
CREATE INDEX "PieceworkEntry_date_idx" ON "PieceworkEntry"("date");

-- CreateIndex
CREATE INDEX "PieceworkEntry_productionOrderId_idx" ON "PieceworkEntry"("productionOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollPayment_voucherId_key" ON "PayrollPayment"("voucherId");

-- CreateIndex
CREATE INDEX "PayrollPayment_runId_idx" ON "PayrollPayment"("runId");

-- CreateIndex
CREATE INDEX "PayrollPayment_date_idx" ON "PayrollPayment"("date");

-- CreateIndex
CREATE INDEX "PayrollPaymentLine_paymentId_idx" ON "PayrollPaymentLine"("paymentId");

-- AddForeignKey
ALTER TABLE "TimesheetLine" ADD CONSTRAINT "TimesheetLine_period_fkey" FOREIGN KEY ("period") REFERENCES "Timesheet"("period") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimesheetLine" ADD CONSTRAINT "TimesheetLine_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PieceworkEntry" ADD CONSTRAINT "PieceworkEntry_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PieceworkEntry" ADD CONSTRAINT "PieceworkEntry_productionOrderId_fkey" FOREIGN KEY ("productionOrderId") REFERENCES "ProductionOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollPayment" ADD CONSTRAINT "PayrollPayment_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PayrollRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollPayment" ADD CONSTRAINT "PayrollPayment_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "CashVoucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollPaymentLine" ADD CONSTRAINT "PayrollPaymentLine_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PayrollPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollPaymentLine" ADD CONSTRAINT "PayrollPaymentLine_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Bảng lương đã chốt trước đây: chưa tách được lương và phụ cấp, ghi cả vào lương thời gian để cộng ngang vẫn đúng.
UPDATE "PayrollLine" SET "timePay" = "gross" - "adjustment";

-- Hai loại thu chi hệ thống: nộp bảo hiểm và nộp thuế TNCN. Khớp prisma/seed.ts; TK 3382, 3383, 3384, 3385, 3335 đã có từ các bản trước.
INSERT INTO "CashCategory" ("code", "name", "kind", "partnerType", "isDefault", "isActive", "isSystem", "sortOrder", "defaultAccountCode")
SELECT v."code", v."name", 'CHI'::"VoucherKind", 'KHAC'::"PartnerType", false, true, true, v."sortOrder", v."account"
FROM (VALUES
  ('CHI_BAO_HIEM', 'Nộp bảo hiểm, kinh phí công đoàn', 21, '3383'),
  ('CHI_THUE_TNCN', 'Nộp thuế TNCN', 22, '3335')
) AS v("code", "name", "sortOrder", "account")
WHERE NOT EXISTS (SELECT 1 FROM "CashCategory" c WHERE c."kind" = 'CHI'::"VoucherKind" AND lower(c."name") = lower(v."name"))
ON CONFLICT ("code") DO NOTHING;
