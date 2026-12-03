-- CreateEnum
CREATE TYPE "ClosetCategory" AS ENUM ('TOP', 'BOTTOM', 'DRESS', 'MANTO', 'OUTERWEAR', 'SHOES', 'BAG', 'SCARF', 'JEWELRY', 'ACCESSORY', 'OTHER');

-- CreateEnum
CREATE TYPE "ClosetSeason" AS ENUM ('SPRING', 'SUMMER', 'AUTUMN', 'WINTER');

-- CreateEnum
CREATE TYPE "ClosetItemSource" AS ENUM ('UPLOAD', 'DIVINE_ORDER');

-- CreateEnum
CREATE TYPE "ClosetImageStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "ClosetEntryStatus" AS ENUM ('PLANNED', 'WORN');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "signupSource" TEXT;

-- CreateTable
CREATE TABLE "ClosetItem" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT,
    "category" "ClosetCategory",
    "colors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "seasons" "ClosetSeason"[] DEFAULT ARRAY[]::"ClosetSeason"[],
    "occasions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "brand" TEXT,
    "size" TEXT,
    "purchasePrice" INTEGER,
    "purchasedAt" TIMESTAMP(3),
    "notes" TEXT,
    "source" "ClosetItemSource" NOT NULL DEFAULT 'UPLOAD',
    "productId" UUID,
    "orderItemId" UUID,
    "originalImageUrl" TEXT,
    "imageUrl" TEXT,
    "thumbUrl" TEXT,
    "imageStatus" "ClosetImageStatus" NOT NULL DEFAULT 'PENDING',
    "imageAttempts" INTEGER NOT NULL DEFAULT 0,
    "imageError" TEXT,
    "processingStartedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "aiTagged" BOOLEAN NOT NULL DEFAULT false,
    "isFavorite" BOOLEAN NOT NULL DEFAULT false,
    "wearCount" INTEGER NOT NULL DEFAULT 0,
    "lastWornAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ClosetItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClosetOutfit" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "occasion" TEXT,
    "seasons" "ClosetSeason"[] DEFAULT ARRAY[]::"ClosetSeason"[],
    "notes" TEXT,
    "isFavorite" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ClosetOutfit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClosetOutfitItem" (
    "id" UUID NOT NULL,
    "outfitId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ClosetOutfitItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClosetCalendarEntry" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "outfitId" UUID NOT NULL,
    "status" "ClosetEntryStatus" NOT NULL DEFAULT 'PLANNED',
    "note" TEXT,
    "wornAppliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClosetCalendarEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClosetItem_userId_isDeleted_createdAt_idx" ON "ClosetItem"("userId", "isDeleted", "createdAt");

-- CreateIndex
CREATE INDEX "ClosetItem_userId_category_idx" ON "ClosetItem"("userId", "category");

-- CreateIndex
CREATE INDEX "ClosetItem_imageStatus_createdAt_idx" ON "ClosetItem"("imageStatus", "createdAt");

-- CreateIndex
CREATE INDEX "ClosetItem_createdAt_idx" ON "ClosetItem"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClosetItem_userId_orderItemId_key" ON "ClosetItem"("userId", "orderItemId");

-- CreateIndex
CREATE INDEX "ClosetOutfit_userId_isDeleted_createdAt_idx" ON "ClosetOutfit"("userId", "isDeleted", "createdAt");

-- CreateIndex
CREATE INDEX "ClosetOutfitItem_itemId_idx" ON "ClosetOutfitItem"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ClosetOutfitItem_outfitId_itemId_key" ON "ClosetOutfitItem"("outfitId", "itemId");

-- CreateIndex
CREATE INDEX "ClosetCalendarEntry_userId_date_idx" ON "ClosetCalendarEntry"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "ClosetCalendarEntry_userId_date_outfitId_key" ON "ClosetCalendarEntry"("userId", "date", "outfitId");

-- AddForeignKey
ALTER TABLE "ClosetItem" ADD CONSTRAINT "ClosetItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClosetItem" ADD CONSTRAINT "ClosetItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClosetOutfit" ADD CONSTRAINT "ClosetOutfit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClosetOutfitItem" ADD CONSTRAINT "ClosetOutfitItem_outfitId_fkey" FOREIGN KEY ("outfitId") REFERENCES "ClosetOutfit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClosetOutfitItem" ADD CONSTRAINT "ClosetOutfitItem_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ClosetItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClosetCalendarEntry" ADD CONSTRAINT "ClosetCalendarEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClosetCalendarEntry" ADD CONSTRAINT "ClosetCalendarEntry_outfitId_fkey" FOREIGN KEY ("outfitId") REFERENCES "ClosetOutfit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

