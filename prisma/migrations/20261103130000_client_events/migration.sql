CREATE TABLE "ClientEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "props" JSONB NOT NULL,
    "sessionId" TEXT,
    "ts" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ClientEvent_name_ts_idx" ON "ClientEvent"("name", "ts");
CREATE INDEX "ClientEvent_userId_ts_idx" ON "ClientEvent"("userId", "ts");
