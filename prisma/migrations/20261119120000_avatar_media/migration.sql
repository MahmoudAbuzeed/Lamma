-- The uploaded image a profile picture points at. avatarUrl stays the value
-- every reader uses; this id lets the server replace and clean up the asset.
ALTER TABLE "User" ADD COLUMN "avatarMediaId" TEXT;
