-- Đợt 10: sổ kế toán hộ kinh doanh (Thông tư 152/2025/TT-BTC). Thiết lập thuế của từng năm và ngành nghề chọn riêng cho mặt hàng.
-- Chỉ thêm bảng và một cột có thể trống: dữ liệu và số liệu đang có không đổi.
CREATE TABLE "HouseholdTaxYear" (
    "year" INTEGER NOT NULL,
    "band" TEXT NOT NULL,
    "method" TEXT,
    "exemptRevenue" DECIMAL(65,30) NOT NULL,
    "exemptGroup" TEXT,
    "mainGroup" TEXT NOT NULL,
    "groups" JSONB NOT NULL,
    "incomeRate" DECIMAL(65,30) NOT NULL,
    "pitReduction" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "expenseMap" JSONB NOT NULL DEFAULT '{}',
    "place" TEXT,
    "ownerName" TEXT,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "HouseholdTaxYear_pkey" PRIMARY KEY ("year")
);
ALTER TABLE "Product" ADD COLUMN "taxGroup" TEXT;
