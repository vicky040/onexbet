-- A bank account can carry an uploaded UPI QR code, stored as an image data
-- URL. Nullable, so existing accounts are untouched.
ALTER TABLE "BankAccount" ADD COLUMN "upiQr" TEXT;
