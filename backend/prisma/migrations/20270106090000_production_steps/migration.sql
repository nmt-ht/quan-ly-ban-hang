-- Đợt 16: công đoạn sản xuất. Quy trình của thành phẩm, công đoạn của lệnh (chép từ quy trình) và phiếu ghi sản lượng; chỉ thêm bảng mới.
CREATE TABLE "ProductStep" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "team" TEXT,
    "days" INTEGER NOT NULL DEFAULT 0,
    "unitPrice" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductStep_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProductStep_productId_idx" ON "ProductStep"("productId");
ALTER TABLE "ProductStep" ADD CONSTRAINT "ProductStep_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProductionStep" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "team" TEXT,
    "days" INTEGER NOT NULL DEFAULT 0,
    "unitPrice" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductionStep_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProductionStep_orderId_idx" ON "ProductionStep"("orderId");
ALTER TABLE "ProductionStep" ADD CONSTRAINT "ProductionStep_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ProductionOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProductionStepEntry" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "quantity" DECIMAL(65,30) NOT NULL,
    "scrap" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "employeeId" TEXT,
    "note" TEXT,
    "pieceworkId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductionStepEntry_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductionStepEntry_pieceworkId_key" ON "ProductionStepEntry"("pieceworkId");
CREATE INDEX "ProductionStepEntry_stepId_idx" ON "ProductionStepEntry"("stepId");
CREATE INDEX "ProductionStepEntry_date_idx" ON "ProductionStepEntry"("date");
ALTER TABLE "ProductionStepEntry" ADD CONSTRAINT "ProductionStepEntry_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "ProductionStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductionStepEntry" ADD CONSTRAINT "ProductionStepEntry_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ProductionStepEntry" ADD CONSTRAINT "ProductionStepEntry_pieceworkId_fkey" FOREIGN KEY ("pieceworkId") REFERENCES "PieceworkEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
