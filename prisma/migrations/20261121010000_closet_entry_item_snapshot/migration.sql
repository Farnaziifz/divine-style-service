-- AlterTable
ALTER TABLE "ClosetCalendarEntry" ADD COLUMN     "itemIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
