-- Hoá đơn gộp theo ngày cho bán lẻ (khách không lấy hoá đơn lẻ): một hoá đơn ứng với nhiều đợt giao.
-- CreateTable
CREATE TABLE "EInvoiceBatch" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "templateCode" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "issueDate" DATE NOT NULL,
    "buyer" JSONB NOT NULL,
    "lines" JSONB NOT NULL,
    "groups" JSONB NOT NULL,
    "taxable" DECIMAL(65,30) NOT NULL,
    "vat" DECIMAL(65,30) NOT NULL,
    "total" DECIMAL(65,30) NOT NULL,
    "reason" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EInvoiceBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EInvoiceBatchItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "isLive" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "EInvoiceBatchItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EInvoiceBatch_date_idx" ON "EInvoiceBatch"("date");
CREATE INDEX "EInvoiceBatch_issueDate_idx" ON "EInvoiceBatch"("issueDate");
CREATE INDEX "EInvoiceBatchItem_batchId_idx" ON "EInvoiceBatchItem"("batchId");
CREATE INDEX "EInvoiceBatchItem_deliveryId_idx" ON "EInvoiceBatchItem"("deliveryId");

-- Một đợt giao chỉ nằm trong một hoá đơn gộp còn hiệu lực.
CREATE UNIQUE INDEX "EInvoiceBatchItem_live_delivery_key" ON "EInvoiceBatchItem"("deliveryId") WHERE "isLive";
-- Số hoá đơn (mẫu số + ký hiệu + số, bỏ số 0 đầu) duy nhất trong các hoá đơn gộp còn hiệu lực; xuyên với "EInvoice" kiểm tra trong transaction.
CREATE UNIQUE INDEX "EInvoiceBatch_live_number_key" ON "EInvoiceBatch"("templateCode", "series", (ltrim("number", '0'))) WHERE "status" = 'ISSUED';

ALTER TABLE "EInvoiceBatch" ADD CONSTRAINT "EInvoiceBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EInvoiceBatchItem" ADD CONSTRAINT "EInvoiceBatchItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "EInvoiceBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EInvoiceBatchItem" ADD CONSTRAINT "EInvoiceBatchItem_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "SalesOrderDelivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
