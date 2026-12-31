-- AlterTable: existing users keep the date format they have.
ALTER TABLE "users" ADD COLUMN "language" TEXT,
ALTER COLUMN "date_format" SET DEFAULT 'locale';
