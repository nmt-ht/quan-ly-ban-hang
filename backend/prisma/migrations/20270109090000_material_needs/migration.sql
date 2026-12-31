-- Đợt 19: nhu cầu vật tư cho sản xuất. Ngày nhà cung cấp hẹn giao của đơn mua, số ngày giao hàng thường lệ của nhà cung cấp.
ALTER TABLE "PurchaseOrder" ADD COLUMN "expectedDate" DATE;
ALTER TABLE "Supplier" ADD COLUMN "leadDays" INTEGER NOT NULL DEFAULT 0;
