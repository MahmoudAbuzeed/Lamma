-- AlterTable
ALTER TABLE "Quiz" ADD COLUMN "drawCount" INTEGER;

-- CreateTable
CREATE TABLE "QuizBankProgress" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "seen" JSONB NOT NULL DEFAULT '{}',
    "rounds" INTEGER NOT NULL DEFAULT 0,
    "drawId" TEXT,
    "drawVersion" INTEGER,
    "drawItemIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "drawnAt" TIMESTAMP(3),
    "prevVersion" INTEGER,
    "prevItemIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuizBankProgress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QuizBankProgress_quizId_idx" ON "QuizBankProgress"("quizId");

-- CreateIndex
CREATE UNIQUE INDEX "QuizBankProgress_userId_quizId_key" ON "QuizBankProgress"("userId", "quizId");

-- AddForeignKey
ALTER TABLE "QuizBankProgress" ADD CONSTRAINT "QuizBankProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizBankProgress" ADD CONSTRAINT "QuizBankProgress_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "Quiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;
