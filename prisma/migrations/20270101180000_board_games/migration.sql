-- Games with no quiz: what a player finished alone, and the photos each player has met.
CREATE TABLE "BoardPlay" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "game" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "correct" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "ms" INTEGER NOT NULL,
    "xpAwarded" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardPlay_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BoardPlay_userId_game_score_idx" ON "BoardPlay"("userId", "game", "score");

CREATE INDEX "BoardPlay_userId_createdAt_idx" ON "BoardPlay"("userId", "createdAt");

CREATE TABLE "BoardSeen" (
    "userId" TEXT NOT NULL,
    "game" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardSeen_pkey" PRIMARY KEY ("userId","game","itemId")
);

ALTER TABLE "BoardPlay" ADD CONSTRAINT "BoardPlay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BoardSeen" ADD CONSTRAINT "BoardSeen_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
