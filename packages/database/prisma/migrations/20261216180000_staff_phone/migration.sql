-- Step 7.24 (flow.md 2.1, 2.2): staff have an email, a phone, or both, and sign in with either.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "phone" TEXT,
ALTER COLUMN "email" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");


-- Hand-written.
ALTER TABLE "users" ADD CONSTRAINT "users_contact_check" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL);
ALTER TABLE "users" ADD CONSTRAINT "users_phone_check" CHECK ("phone" ~ '^\+[1-9][0-9]{6,14}$');

-- The backup (docs/deploy.md) reads which migrations a database has. The table is Prisma's
-- own and is missing where migrations are only compared (the shadow database).
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    GRANT SELECT ON "_prisma_migrations" TO gearva_platform;
  END IF;
END $$;
