-- Đợt 14: tờ khai thuế TNCN. Danh sách người phụ thuộc và uỷ quyền quyết toán theo năm; chỉ thêm bảng mới.
CREATE TYPE "DependentRelation" AS ENUM ('CON', 'VO_CHONG', 'CHA_ME', 'KHAC');

CREATE TABLE "EmployeeDependent" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "birthDate" DATE NOT NULL,
    "taxCode" TEXT NOT NULL,
    "relation" "DependentRelation" NOT NULL,
    "fromMonth" TEXT NOT NULL,
    "toMonth" TEXT,

    CONSTRAINT "EmployeeDependent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EmployeeDependent_employeeId_idx" ON "EmployeeDependent"("employeeId");
CREATE INDEX "EmployeeDependent_taxCode_idx" ON "EmployeeDependent"("taxCode");
ALTER TABLE "EmployeeDependent" ADD CONSTRAINT "EmployeeDependent_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PitAuthorization" (
    "year" INTEGER NOT NULL,
    "employeeId" TEXT NOT NULL,

    CONSTRAINT "PitAuthorization_pkey" PRIMARY KEY ("year", "employeeId")
);
ALTER TABLE "PitAuthorization" ADD CONSTRAINT "PitAuthorization_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
