ALTER TABLE "CreditLedgerEntry" ADD COLUMN "checkoutOrderId" UUID;
CREATE INDEX "CreditLedgerEntry_checkoutOrderId_idx" ON "CreditLedgerEntry" ("checkoutOrderId");
ALTER TABLE "PaymentTransaction" ADD COLUMN "retryAt" TIMESTAMP(3);
CREATE INDEX "PaymentTransaction_retryAt_idx" ON "PaymentTransaction" ("retryAt");
