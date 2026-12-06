-- Bán lẻ tại quầy: khách lẻ dùng chung (một dòng) và cờ đơn bán lẻ.
ALTER TABLE "Customer" ADD COLUMN "isWalkIn" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "Customer_walk_in_key" ON "Customer" ("isWalkIn") WHERE "isWalkIn";

ALTER TABLE "SalesOrder" ADD COLUMN "isRetail" BOOLEAN NOT NULL DEFAULT false;
