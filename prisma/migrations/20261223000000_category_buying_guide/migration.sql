ALTER TABLE "Category"
  ADD COLUMN "seoHeading" TEXT,
  ADD COLUMN "buyingGuide" TEXT,
  ADD COLUMN "relatedArticleSlugs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
