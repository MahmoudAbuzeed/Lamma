-- CreateTable
CREATE TABLE "ScoreDare" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "playId" TEXT NOT NULL,
    "quizId" TEXT,
    "quizVersion" INTEGER NOT NULL DEFAULT 0,
    "modeId" TEXT,
    "difficulty" "Difficulty" NOT NULL DEFAULT 'MEDIUM',
    "itemIds" TEXT[],
    "game" TEXT,
    "deal" JSONB,
    "score" INTEGER NOT NULL,
    "correct" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "ms" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScoreDare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DareAnswer" (
    "id" TEXT NOT NULL,
    "dareId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "playId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "correct" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "ms" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DareAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ScoreDare_code_key" ON "ScoreDare"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ScoreDare_playId_key" ON "ScoreDare"("playId");

-- CreateIndex
CREATE INDEX "ScoreDare_userId_createdAt_idx" ON "ScoreDare"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ScoreDare_createdAt_idx" ON "ScoreDare"("createdAt");

-- CreateIndex
CREATE INDEX "DareAnswer_userId_createdAt_idx" ON "DareAnswer"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "DareAnswer_playId_idx" ON "DareAnswer"("playId");

-- CreateIndex
CREATE UNIQUE INDEX "DareAnswer_dareId_userId_key" ON "DareAnswer"("dareId", "userId");

-- AddForeignKey
ALTER TABLE "ScoreDare" ADD CONSTRAINT "ScoreDare_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScoreDare" ADD CONSTRAINT "ScoreDare_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "Quiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScoreDare" ADD CONSTRAINT "ScoreDare_modeId_fkey" FOREIGN KEY ("modeId") REFERENCES "Mode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DareAnswer" ADD CONSTRAINT "DareAnswer_dareId_fkey" FOREIGN KEY ("dareId") REFERENCES "ScoreDare"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DareAnswer" ADD CONSTRAINT "DareAnswer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

