-- CreateTable
CREATE TABLE "CollectionPlan" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "note" TEXT,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectionPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectionPlanLine" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "customerId" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "planDate" DATE NOT NULL,
    "assigneeId" TEXT,
    "assigneeName" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectionPlanLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashForecastItem" (
    "id" TEXT NOT NULL,
    "kind" "VoucherKind" NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "description" TEXT NOT NULL,
    "monthly" BOOLEAN NOT NULL DEFAULT false,
    "untilDate" DATE,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashForecastItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CollectionPlan_code_key" ON "CollectionPlan"("code");

-- CreateIndex
CREATE INDEX "CollectionPlanLine_customerId_idx" ON "CollectionPlanLine"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "CollectionPlanLine_planId_customerId_key" ON "CollectionPlanLine"("planId", "customerId");

-- AddForeignKey
ALTER TABLE "CollectionPlanLine" ADD CONSTRAINT "CollectionPlanLine_planId_fkey" FOREIGN KEY ("planId") REFERENCES "CollectionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionPlanLine" ADD CONSTRAINT "CollectionPlanLine_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

