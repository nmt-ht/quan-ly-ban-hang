-- Đợt 18: lịch sản xuất theo năng lực. Phút công của công đoạn, tổ (số người, giờ làm), ngày làm và ngày nghỉ của xưởng, lệnh làm gấp.
ALTER TABLE "ProductStep" ADD COLUMN "minutes" DECIMAL(65,30) NOT NULL DEFAULT 0;
ALTER TABLE "ProductionStep" ADD COLUMN "minutes" DECIMAL(65,30) NOT NULL DEFAULT 0;
ALTER TABLE "ProductionOrder" ADD COLUMN "urgent" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ProductionTeam" (
    "name" TEXT NOT NULL,
    "workers" INTEGER NOT NULL,
    "hours" DECIMAL(65,30) NOT NULL,

    CONSTRAINT "ProductionTeam_pkey" PRIMARY KEY ("name")
);

CREATE TABLE "WorkshopCalendar" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "workdays" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5, 6]::INTEGER[],

    CONSTRAINT "WorkshopCalendar_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WorkshopHoliday" (
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "WorkshopHoliday_pkey" PRIMARY KEY ("date")
);
