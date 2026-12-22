ALTER TABLE "OfflineSale"
  ADD COLUMN "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
  ADD COLUMN "paymentReference" TEXT,
  ADD COLUMN "snappFeeAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

CREATE TABLE "SnappFinanceRecord" (
  "id" UUID NOT NULL,
  "sourceKey" TEXT NOT NULL,
  "feePercent" DECIMAL(5,2) NOT NULL,
  "expectedAt" TIMESTAMP(3),
  "expectedSource" TEXT NOT NULL DEFAULT 'RULE',
  "reference" TEXT,
  "note" TEXT,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SnappFinanceRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SnappFinanceRecord_sourceKey_key" ON "SnappFinanceRecord"("sourceKey");
CREATE INDEX "SnappFinanceRecord_expectedAt_idx" ON "SnappFinanceRecord"("expectedAt");

CREATE TABLE "SnappFinanceReceipt" (
  "id" UUID NOT NULL,
  "sourceKey" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL,
  "reference" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "isDeleted" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "SnappFinanceReceipt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SnappFinanceReceipt_idempotencyKey_key" ON "SnappFinanceReceipt"("idempotencyKey");
CREATE INDEX "SnappFinanceReceipt_sourceKey_idx" ON "SnappFinanceReceipt"("sourceKey");
CREATE INDEX "SnappFinanceReceipt_receivedAt_idx" ON "SnappFinanceReceipt"("receivedAt");
