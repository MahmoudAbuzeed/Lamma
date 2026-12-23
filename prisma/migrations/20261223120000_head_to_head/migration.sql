-- The record between two players is read from the matches both finished; this
-- table keeps only what they agreed about it: when it was last reset, and a
-- reset one of them asked for that the other has not answered.
CREATE TABLE "HeadToHead" (
    "id" TEXT NOT NULL,
    "userLowId" TEXT NOT NULL,
    "userHighId" TEXT NOT NULL,
    "resetAt" TIMESTAMP(3),
    "resetCount" INTEGER NOT NULL DEFAULT 0,
    "resetRequestedById" TEXT,
    "resetRequestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HeadToHead_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "HeadToHead_userHighId_idx" ON "HeadToHead"("userHighId");

CREATE UNIQUE INDEX "HeadToHead_userLowId_userHighId_key" ON "HeadToHead"("userLowId", "userHighId");

-- A player's matches were only reachable through (matchId, userId).
CREATE INDEX "MatchPlayer_userId_idx" ON "MatchPlayer"("userId");

ALTER TABLE "HeadToHead" ADD CONSTRAINT "HeadToHead_userLowId_fkey" FOREIGN KEY ("userLowId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "HeadToHead" ADD CONSTRAINT "HeadToHead_userHighId_fkey" FOREIGN KEY ("userHighId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
