-- CreateEnum
CREATE TYPE "AssetCondition" AS ENUM ('TOT', 'HONG', 'KHONG_CAN', 'MAT');

-- AlterTable
ALTER TABLE "FixedAsset" ADD COLUMN     "department" TEXT;

-- CreateTable
CREATE TABLE "AssetTransfer" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "fromDepartment" TEXT,
    "toDepartment" TEXT NOT NULL,
    "fromAccount" TEXT NOT NULL,
    "toAccount" TEXT NOT NULL,
    "reason" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetCount" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "members" TEXT,
    "note" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetCountLine" (
    "id" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "assetId" TEXT,
    "name" TEXT NOT NULL,
    "department" TEXT,
    "cost" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "accumulated" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "condition" "AssetCondition" NOT NULL,
    "note" TEXT,

    CONSTRAINT "AssetCountLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AssetTransfer_code_key" ON "AssetTransfer"("code");

-- CreateIndex
CREATE INDEX "AssetTransfer_assetId_idx" ON "AssetTransfer"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "AssetCount_code_key" ON "AssetCount"("code");

-- CreateIndex
CREATE INDEX "AssetCountLine_countId_idx" ON "AssetCountLine"("countId");

-- CreateIndex
CREATE INDEX "AssetCountLine_assetId_idx" ON "AssetCountLine"("assetId");

-- AddForeignKey
ALTER TABLE "AssetTransfer" ADD CONSTRAINT "AssetTransfer_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetCountLine" ADD CONSTRAINT "AssetCountLine_countId_fkey" FOREIGN KEY ("countId") REFERENCES "AssetCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetCountLine" ADD CONSTRAINT "AssetCountLine_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

