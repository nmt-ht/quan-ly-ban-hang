-- Chiết khấu thương mại sau bán (TK 5211) dùng chung phiếu giảm giá; chiết khấu thanh toán (TK 635) là phiếu riêng CK….
ALTER TYPE "JournalSource" ADD VALUE IF NOT EXISTS 'PAYMENT_DISCOUNT';
CREATE TYPE "AllowanceKind" AS ENUM ('GIAM_GIA', 'CHIET_KHAU_TM');
ALTER TABLE "SalesAllowance" ADD COLUMN "kind" "AllowanceKind" NOT NULL DEFAULT 'GIAM_GIA';
CREATE TABLE "PaymentDiscount" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "reason" TEXT NOT NULL,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaymentDiscount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PaymentDiscount_code_key" ON "PaymentDiscount"("code");
CREATE INDEX "PaymentDiscount_orderId_idx" ON "PaymentDiscount"("orderId");
ALTER TABLE "PaymentDiscount" ADD CONSTRAINT "PaymentDiscount_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
