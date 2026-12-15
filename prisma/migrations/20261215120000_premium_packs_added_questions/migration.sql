-- A pack for paying players: set by admins, read with the `premiumPacks` capability.
ALTER TABLE "Quiz" ADD COLUMN "isPremium" BOOLEAN NOT NULL DEFAULT false;

-- A catalogue question an admin put in a quiz from another one: the files do
-- not have it, so the row carries the whole question and where it came from.
ALTER TABLE "CatalogQuestionEdit" ADD COLUMN "added" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CatalogQuestionEdit" ADD COLUMN "sourceQuizId" TEXT;
ALTER TABLE "CatalogQuestionEdit" ADD COLUMN "sourceItemId" TEXT;
