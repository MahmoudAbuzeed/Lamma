-- Apple's refresh token for a Sign in with Apple user, sealed. It is what
-- deleting the account revokes, so the row has no foreign key: it outlives the
-- account until Apple has confirmed the revocation.
CREATE TABLE "AppleCredential" (
    "appleId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "refreshToken" TEXT NOT NULL,
    "pendingSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppleCredential_pkey" PRIMARY KEY ("appleId")
);

CREATE INDEX "AppleCredential_userId_idx" ON "AppleCredential"("userId");
