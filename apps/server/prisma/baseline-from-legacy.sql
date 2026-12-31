-- Baseline: existing Postgres (keep data) after an old `db push` / missing migration files.
-- Fixes: drift on relay_configs + "migrations applied but missing from local directory".
--
-- Run:
--   pnpm --filter @bunker46/server run db:baseline-legacy
-- (from the repo root, with DATABASE_URL in .env; prisma runs from apps/server)
--
-- Afterwards the DB matches schema.prisma and only 20260330100000_initial_schema is
-- registered (via migrate resolve). From then on, pnpm db:migrate works again.

BEGIN;

-- Old shape: UNIQUE (url). New shape: user_id + UNIQUE (user_id, url).
ALTER TABLE "relay_configs" DROP CONSTRAINT IF EXISTS "relay_configs_url_key";
DROP INDEX IF EXISTS "relay_configs_url_key";

ALTER TABLE "relay_configs" ADD COLUMN IF NOT EXISTS "user_id" TEXT;

UPDATE "relay_configs" rc
SET "user_id" = (SELECT u.id FROM "users" u ORDER BY u.created_at ASC LIMIT 1)
WHERE rc."user_id" IS NULL
  AND EXISTS (SELECT 1 FROM "users");

DELETE FROM "relay_configs" WHERE "user_id" IS NULL;

ALTER TABLE "relay_configs" ALTER COLUMN "user_id" SET NOT NULL;

ALTER TABLE "relay_configs" DROP CONSTRAINT IF EXISTS "relay_configs_user_id_fkey";

ALTER TABLE "relay_configs"
  ADD CONSTRAINT "relay_configs_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "relay_configs_user_id_url_key";
CREATE UNIQUE INDEX "relay_configs_user_id_url_key" ON "relay_configs" ("user_id", "url");

CREATE INDEX IF NOT EXISTS "relay_configs_user_id_idx" ON "relay_configs" ("user_id");

-- Delete old migration records that are no longer in the repo (they cause P3006 / drift).
DO $$
BEGIN
  IF to_regclass('public."_prisma_migrations"') IS NOT NULL THEN
    DELETE FROM "_prisma_migrations";
  END IF;
END $$;

COMMIT;
