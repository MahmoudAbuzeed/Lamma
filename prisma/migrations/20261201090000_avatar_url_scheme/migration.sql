-- Production stored avatar links built from API_PUBLIC_URL cut down to its host
-- (no scheme), which no client can load. Those rows get the https:// they lacked.
UPDATE "User"
SET "avatarUrl" = 'https://' || "avatarUrl"
WHERE "avatarUrl" ~ '^[A-Za-z0-9.-]+/api/media/[^/]+/avatar$';
