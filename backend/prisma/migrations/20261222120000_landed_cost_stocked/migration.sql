-- Số lượng (ĐVT chính) đã nhận phần chi phí vào kho lúc phân bổ; NULL với hoá đơn ghi trước bản này.
ALTER TABLE "PurchaseCostAllocation" ADD COLUMN "stockedQuantity" DECIMAL(65,30);
