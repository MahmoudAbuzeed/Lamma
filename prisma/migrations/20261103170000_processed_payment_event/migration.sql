-- CreateTable
CREATE TABLE "ProcessedPaymentEvent" (
    "provider" "PaymentProvider" NOT NULL,
    "eventKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedPaymentEvent_pkey" PRIMARY KEY ("provider","eventKey")
);
