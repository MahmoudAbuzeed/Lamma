-- Lamma's content rules, for the rows that already exist.

-- Religion is Islam only: the Greek mythology bank left the catalogue. The
-- seed never removes a quiz, so the row is retired here, found by its tag.
UPDATE "Quiz"
SET "status" = 'REMOVED', "removedAt" = NOW(), "updatedAt" = NOW()
WHERE 'catalog:topic-greek-mythology' = ANY ("tags")
  AND "status" <> 'REMOVED';

-- Badges for a feast that is not Islamic are no longer awarded or listed;
-- progress already earned stays with its player.
UPDATE "BadgeDefinition"
SET "isActive" = false, "updatedAt" = NOW()
WHERE "slug" IN ('coptic-christmas', 'valentine');

-- Palestine only: the land has one country code.
UPDATE "User" SET "country" = 'PS' WHERE upper(btrim("country")) = 'IL';
UPDATE "LeaderboardEntry" SET "country" = 'PS' WHERE upper(btrim("country")) = 'IL';
