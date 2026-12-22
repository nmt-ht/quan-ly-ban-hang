-- Phần chi phí mua hàng đã theo hàng bán ra khi huỷ hoá đơn, để sổ chi tiết vật tư khớp với TK 155 / 156.
ALTER TABLE "PurchaseCostAllocation" ADD COLUMN "undoneToCogs" DECIMAL(65,30) NOT NULL DEFAULT 0;
