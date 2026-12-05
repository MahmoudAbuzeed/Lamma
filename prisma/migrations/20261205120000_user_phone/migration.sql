-- A phone account signs in with a code sent to this number (E.164). Unique, so
-- one number is one account; null for every account that signs in another way.
ALTER TABLE "User" ADD COLUMN "phone" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_phone_key" ON "User"("phone");
