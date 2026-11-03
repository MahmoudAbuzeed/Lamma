-- Duplicate-detection fingerprint
ALTER TABLE "Quiz" ADD COLUMN "contentHash" TEXT;
CREATE INDEX "Quiz_contentHash_idx" ON "Quiz"("contentHash");

-- Trigram search over titles and descriptions (Arabic and Latin)
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "Quiz_title_trgm_idx" ON "Quiz" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "Quiz_description_trgm_idx" ON "Quiz" USING GIN ("description" gin_trgm_ops);
CREATE INDEX "Quiz_tags_idx" ON "Quiz" USING GIN ("tags");
