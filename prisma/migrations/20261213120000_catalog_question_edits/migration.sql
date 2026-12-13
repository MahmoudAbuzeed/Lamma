-- Admins edit and remove catalogue questions; the seed applies these rows over
-- content/catalog on every start.
CREATE TABLE "CatalogQuestionEdit" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "removed" BOOLEAN NOT NULL DEFAULT false,
    "item" JSONB,
    "original" JSONB NOT NULL,
    "policyKept" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT,
    "editedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogQuestionEdit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CatalogQuestionEdit_slug_itemId_key" ON "CatalogQuestionEdit"("slug", "itemId");

ALTER TABLE "CatalogQuestionEdit" ADD CONSTRAINT "CatalogQuestionEdit_editedById_fkey" FOREIGN KEY ("editedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
