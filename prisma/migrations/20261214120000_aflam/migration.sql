-- Aflam (two-team film charades) is a match that plays no quiz, and keeps one
-- row per finished turn.
ALTER TABLE "Match" ALTER COLUMN "quizId" DROP NOT NULL;

CREATE TABLE "AflamTurn" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "turnIdx" INTEGER NOT NULL,
    "team" INTEGER NOT NULL,
    "actorId" TEXT,
    "pickedById" TEXT,
    "titleId" TEXT,
    "title" TEXT,
    "source" TEXT,
    "outcome" TEXT NOT NULL,
    "guessedById" TEXT,
    "ms" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AflamTurn_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AflamTurn_matchId_turnIdx_key" ON "AflamTurn"("matchId", "turnIdx");

ALTER TABLE "AflamTurn" ADD CONSTRAINT "AflamTurn_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AflamTurn" ADD CONSTRAINT "AflamTurn_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "AflamTurn" ADD CONSTRAINT "AflamTurn_pickedById_fkey" FOREIGN KEY ("pickedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "AflamTurn" ADD CONSTRAINT "AflamTurn_guessedById_fkey" FOREIGN KEY ("guessedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
