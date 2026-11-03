-- Modern Standard Arabic (`ar`) replaces the Gulf locale (`ar-SA`). Plain
-- string columns, so no enum changes; safe to re-run.
UPDATE "User" SET "locale" = 'ar' WHERE "locale" = 'ar-SA';
UPDATE "Quiz" SET "lang" = 'ar' WHERE "lang" = 'ar-SA';
UPDATE "Room" SET "lang" = 'ar' WHERE "lang" = 'ar-SA';
UPDATE "Room"
SET "settings" = jsonb_set("settings", '{lang}', '"ar"'::jsonb)
WHERE "settings"->>'lang' = 'ar-SA';
UPDATE "DeviceToken" SET "lang" = 'ar' WHERE "lang" = 'ar-SA';

-- Daily tables are unique per (date, lang[, slug]): drop the Gulf row where an
-- `ar` row already exists for the same day, then rename the rest.
-- MissionProgress cascades on Mission; nothing references DailyDose.
DELETE FROM "DailyDose" d
USING "DailyDose" a
WHERE d."lang" = 'ar-SA' AND a."lang" = 'ar' AND a."date" = d."date";
UPDATE "DailyDose" SET "lang" = 'ar' WHERE "lang" = 'ar-SA';

DELETE FROM "Mission" m
USING "Mission" a
WHERE m."lang" = 'ar-SA' AND a."lang" = 'ar' AND a."date" = m."date" AND a."slug" = m."slug";
UPDATE "Mission" SET "lang" = 'ar' WHERE "lang" = 'ar-SA';

-- The per-language play badge: keep its progress rows by renaming in place.
UPDATE "BadgeDefinition"
SET "rule" = jsonb_set("rule", '{metric}', '"plays_lang:ar"'::jsonb)
WHERE "rule"->>'metric' = 'plays_lang:ar-SA';
UPDATE "BadgeDefinition"
SET "slug" = 'bil-fusha'
WHERE "slug" = 'bil-khaleeji'
  AND NOT EXISTS (SELECT 1 FROM "BadgeDefinition" WHERE "slug" = 'bil-fusha');
