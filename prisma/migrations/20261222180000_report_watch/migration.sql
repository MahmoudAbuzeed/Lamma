-- When a moderator first opened the reported room's call; the watch window runs from it.
ALTER TABLE "Report" ADD COLUMN "watchOpenedAt" TIMESTAMP(3);
