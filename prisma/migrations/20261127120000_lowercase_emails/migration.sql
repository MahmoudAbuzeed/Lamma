-- The auth routes fold an email to lowercase before they store or look it up,
-- so older rows typed with capitals are brought in line. A row whose lowercased
-- address already belongs to another row is left as it is.
UPDATE "User" AS u
SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (
    SELECT 1 FROM "User" AS o WHERE o."email" = lower(u."email")
  );
