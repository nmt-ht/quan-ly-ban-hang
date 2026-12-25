-- CreateEnum
CREATE TYPE "AllocationCriterion" AS ENUM ('VAT_TU', 'NHAN_CONG', 'SAN_LUONG', 'HE_SO');

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "costCoefficient" DECIMAL(65,30) NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "ProductionCost" ADD COLUMN     "allocationId" TEXT,
ADD COLUMN     "toCogs" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CostAllocation" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "labor" DECIMAL(65,30) NOT NULL,
    "overhead" DECIMAL(65,30) NOT NULL,
    "criterion" "AllocationCriterion" NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMP(3),
    "reversedByName" TEXT,

    CONSTRAINT "CostAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CostAllocation_month_idx" ON "CostAllocation"("month");

-- CreateIndex
CREATE INDEX "ProductionCost_allocationId_idx" ON "ProductionCost"("allocationId");

-- AddForeignKey
ALTER TABLE "ProductionCost" ADD CONSTRAINT "ProductionCost_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "CostAllocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

