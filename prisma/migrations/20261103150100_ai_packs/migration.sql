-- CreateEnum
CREATE TYPE "AiPackStatus" AS ENUM ('PENDING', 'READY', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AiPackGenerator" AS ENUM ('AI', 'RULES');

-- CreateEnum
CREATE TYPE "AiPackItemSource" AS ENUM ('CATALOGUE', 'GENERATED', 'SHELF');

-- CreateTable
CREATE TABLE "AiPack" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lang" TEXT NOT NULL DEFAULT 'ar-EG',
    "status" "AiPackStatus" NOT NULL DEFAULT 'PENDING',
    "generator" "AiPackGenerator" NOT NULL DEFAULT 'RULES',
    "title" TEXT NOT NULL,
    "description" TEXT,
    "categoryId" TEXT,
    "subcategoryId" TEXT,
    "seed" TEXT NOT NULL,
    "promptVersion" INTEGER NOT NULL DEFAULT 1,
    "generatedQuizId" TEXT,
    "degradedReason" TEXT,
    "failReason" TEXT,
    "usage" JSONB,
    "reaction" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiPack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiPackItem" (
    "id" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "source" "AiPackItemSource" NOT NULL DEFAULT 'CATALOGUE',
    "playedAt" TIMESTAMP(3),
    "reaction" TEXT,
    "reason" TEXT,

    CONSTRAINT "AiPackItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiPack_userId_createdAt_idx" ON "AiPack"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AiPack_status_expiresAt_idx" ON "AiPack"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "AiPack_status_createdAt_idx" ON "AiPack"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AiPackItem_quizId_idx" ON "AiPackItem"("quizId");

-- CreateIndex
CREATE UNIQUE INDEX "AiPackItem_packId_quizId_key" ON "AiPackItem"("packId", "quizId");

-- AddForeignKey
ALTER TABLE "AiPack" ADD CONSTRAINT "AiPack_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPack" ADD CONSTRAINT "AiPack_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPack" ADD CONSTRAINT "AiPack_subcategoryId_fkey" FOREIGN KEY ("subcategoryId") REFERENCES "Subcategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPackItem" ADD CONSTRAINT "AiPackItem_packId_fkey" FOREIGN KEY ("packId") REFERENCES "AiPack"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPackItem" ADD CONSTRAINT "AiPackItem_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "Quiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;
