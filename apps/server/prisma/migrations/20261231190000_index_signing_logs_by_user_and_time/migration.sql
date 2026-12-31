-- The dashboard reads the logs of one user within a period. The new index also covers queries on
-- user_id alone, so it replaces the old one.

-- CreateIndex
CREATE INDEX "signing_logs_user_id_created_at_idx" ON "signing_logs"("user_id", "created_at");

-- DropIndex
DROP INDEX "signing_logs_user_id_idx";
