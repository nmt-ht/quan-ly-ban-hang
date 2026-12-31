-- Kê khai bảo hiểm: thông tin tham gia của nhân viên, các lần báo tăng, giảm, điều chỉnh (D02-LT), thông tin đơn vị.
CREATE TYPE "LaborContract" AS ENUM ('KHONG_THOI_HAN', 'CO_THOI_HAN', 'KHAC');
CREATE TYPE "InsuranceChange" AS ENUM ('TANG_MOI', 'TANG_LAI', 'DIEU_CHINH_LUONG', 'DIEU_CHINH_CHUC_DANH', 'GIAM_NGHI_VIEC', 'GIAM_NGHI_HUU', 'GIAM_OM_DAU', 'GIAM_THAI_SAN', 'GIAM_KHONG_LUONG', 'GIAM_TAM_HOAN', 'GIAM_KHAC');

ALTER TABLE "Employee"
  ADD COLUMN "socialNo" TEXT,
  ADD COLUMN "birthDate" DATE,
  ADD COLUMN "jobTitle" TEXT,
  ADD COLUMN "workplace" TEXT,
  ADD COLUMN "laborContract" "LaborContract",
  ADD COLUMN "contractDate" DATE,
  ADD COLUMN "clinic" TEXT;

ALTER TABLE "PayrollLine" ADD COLUMN "insuranceBase" DECIMAL(65,30);

CREATE TABLE "InsuranceUnit" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "code" TEXT,
  "office" TEXT,
  "representative" TEXT,
  "representativeNo" TEXT,
  "businessKind" TEXT,
  "industry" TEXT,
  "payMethod" TEXT,
  "subject" TEXT,
  CONSTRAINT "InsuranceUnit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InsuranceDeclaration" (
  "id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "date" DATE NOT NULL,
  "no" TEXT,
  "note" TEXT,
  "isOpening" BOOLEAN NOT NULL DEFAULT false,
  "createdById" TEXT NOT NULL,
  "createdByName" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InsuranceDeclaration_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "InsuranceDeclaration_period_idx" ON "InsuranceDeclaration"("period");

CREATE TABLE "InsuranceDeclarationLine" (
  "id" TEXT NOT NULL,
  "declarationId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "kind" "InsuranceChange" NOT NULL,
  "salary" DECIMAL(65,30) NOT NULL,
  "previousSalary" DECIMAL(65,30),
  "jobTitle" TEXT,
  "fromMonth" TEXT NOT NULL,
  "toMonth" TEXT,
  "effectiveDate" DATE,
  "note" TEXT,
  CONSTRAINT "InsuranceDeclarationLine_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InsuranceDeclarationLine_declarationId_employeeId_key" ON "InsuranceDeclarationLine"("declarationId", "employeeId");
CREATE INDEX "InsuranceDeclarationLine_employeeId_fromMonth_idx" ON "InsuranceDeclarationLine"("employeeId", "fromMonth");
ALTER TABLE "InsuranceDeclarationLine" ADD CONSTRAINT "InsuranceDeclarationLine_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "InsuranceDeclaration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InsuranceDeclarationLine" ADD CONSTRAINT "InsuranceDeclarationLine_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
