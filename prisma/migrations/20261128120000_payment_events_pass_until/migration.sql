-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "passUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "paymentsPreview" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PaymentEventLog" (
    "id" TEXT NOT NULL,
    "provider" "PaymentProvider" NOT NULL,
    "eventId" TEXT,
    "rawType" TEXT,
    "type" TEXT NOT NULL,
    "userId" TEXT,
    "productId" TEXT,
    "environment" TEXT,
    "price" DOUBLE PRECISION,
    "currency" TEXT,
    "outcome" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentEventLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentEventLog_userId_createdAt_idx" ON "PaymentEventLog"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "PaymentEventLog_provider_eventId_idx" ON "PaymentEventLog"("provider", "eventId");

-- CreateIndex
CREATE INDEX "PaymentEventLog_createdAt_idx" ON "PaymentEventLog"("createdAt" DESC);
