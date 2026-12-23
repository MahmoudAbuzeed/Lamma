-- A room its owner pinned stays when everyone leaves, and the players it was
-- pinned with find it again: `pinnedById` owns it, `keptAt` is a player who
-- keeps it on their home, seated or not.
ALTER TABLE "Room" ADD COLUMN "pinnedAt" TIMESTAMP(3),
ADD COLUMN "pinnedById" TEXT;

ALTER TABLE "RoomMember" ADD COLUMN "keptAt" TIMESTAMP(3);

CREATE INDEX "Room_pinnedById_idx" ON "Room"("pinnedById");

-- A player's rooms were only reachable through (roomId, userId).
CREATE INDEX "RoomMember_userId_idx" ON "RoomMember"("userId");

ALTER TABLE "Room" ADD CONSTRAINT "Room_pinnedById_fkey" FOREIGN KEY ("pinnedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
