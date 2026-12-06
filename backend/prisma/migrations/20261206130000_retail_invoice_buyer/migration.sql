-- Người mua lấy hoá đơn của một đơn bán lẻ: khách lẻ dùng chung một bản ghi nên thông tin ghi trên hoá đơn nằm ở đơn.
ALTER TABLE "SalesOrder" ADD COLUMN "invoiceBuyer" JSONB;
