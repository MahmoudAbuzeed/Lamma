-- AlterTable
ALTER TABLE "User" ADD COLUMN     "decorCelebration" TEXT,
ADD COLUMN     "decorFrame" TEXT,
ADD COLUMN     "decorTable" TEXT;

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN     "isPrivate" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "OccasionKit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "PaymentProvider" NOT NULL,
    "orderRef" TEXT NOT NULL,
    "quizId" TEXT,
    "usedAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "occasion" TEXT,
    "name" TEXT,
    "photoId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OccasionKit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserDecor" (
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserDecor_pkey" PRIMARY KEY ("userId","key")
);

-- CreateIndex
CREATE UNIQUE INDEX "OccasionKit_quizId_key" ON "OccasionKit"("quizId");

-- CreateIndex
CREATE INDEX "OccasionKit_userId_createdAt_idx" ON "OccasionKit"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OccasionKit_provider_orderRef_key" ON "OccasionKit"("provider", "orderRef");

-- AddForeignKey
ALTER TABLE "OccasionKit" ADD CONSTRAINT "OccasionKit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OccasionKit" ADD CONSTRAINT "OccasionKit_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "Quiz"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserDecor" ADD CONSTRAINT "UserDecor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

