-- DropForeignKey
ALTER TABLE "DebtReminder" DROP CONSTRAINT "DebtReminder_createdById_fkey";

-- AlterTable
ALTER TABLE "DebtReminder" ALTER COLUMN "createdById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ReminderSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "channel" TEXT NOT NULL DEFAULT 'EMAIL',
    "sendHour" INTEGER NOT NULL DEFAULT 9,
    "skipSunday" BOOLEAN NOT NULL DEFAULT true,
    "daysBefore" INTEGER NOT NULL DEFAULT 0,
    "everyDays" INTEGER NOT NULL DEFAULT 7,
    "minAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "excluded" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "smsTemplate" TEXT,
    "apiKey" TEXT,
    "secretSealed" TEXT,
    "brandname" TEXT,
    "oaId" TEXT,
    "templateId" TEXT,
    "zaloParams" JSONB NOT NULL DEFAULT '[]',
    "sandbox" BOOLEAN NOT NULL DEFAULT true,
    "lastRunDay" DATE,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReminderSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReminderMessage" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "day" DATE NOT NULL,
    "customerId" TEXT,
    "channel" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "balance" DECIMAL(65,30) NOT NULL,
    "overdue" DECIMAL(65,30) NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "providerId" TEXT,
    "claimKey" TEXT,
    "sentByName" TEXT NOT NULL,

    CONSTRAINT "ReminderMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReminderMessage_claimKey_key" ON "ReminderMessage"("claimKey");

-- CreateIndex
CREATE INDEX "ReminderMessage_at_idx" ON "ReminderMessage"("at");

-- AddForeignKey
ALTER TABLE "DebtReminder" ADD CONSTRAINT "DebtReminder_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderMessage" ADD CONSTRAINT "ReminderMessage_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

