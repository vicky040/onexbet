-- Requests for an account that arrive through the Telegram bot, each with the
-- UTR of the UPI payment the person says they made. Not agents yet: an admin
-- verifies the payment and creates the agent by hand.
CREATE TYPE "AccessRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "AccessRequest" (
    "id" TEXT NOT NULL,
    "telegramId" TEXT NOT NULL,
    "telegramUsername" TEXT,
    "name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "utr" TEXT NOT NULL,
    "status" "AccessRequestStatus" NOT NULL DEFAULT 'PENDING',
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccessRequest_pkey" PRIMARY KEY ("id")
);

-- The same payment cannot be claimed twice.
CREATE UNIQUE INDEX "AccessRequest_utr_key" ON "AccessRequest"("utr");

CREATE INDEX "AccessRequest_status_createdAt_idx" ON "AccessRequest"("status", "createdAt");

CREATE INDEX "AccessRequest_telegramId_idx" ON "AccessRequest"("telegramId");
