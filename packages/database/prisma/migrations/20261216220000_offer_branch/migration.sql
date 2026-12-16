-- Step 7.27 (flow.md 10): an offer is for one branch's customers, or for the whole garage
-- (null, as every offer before this step).

-- AlterTable
ALTER TABLE "offers" ADD COLUMN     "branch_id" UUID;

-- CreateIndex
CREATE INDEX "offers_garage_id_branch_id_idx" ON "offers"("garage_id", "branch_id");

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_garage_id_branch_id_fkey" FOREIGN KEY ("garage_id", "branch_id") REFERENCES "branches"("garage_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written: the owner app (database.md 6.4). A person reads which branches they belong
-- to, and sees a branch's offer only when they belong to it.
CREATE POLICY owner_read ON "customer_branches" FOR SELECT TO gearva_app
  USING (EXISTS (
    SELECT 1 FROM "garage_customers" gc
    WHERE gc."id" = "customer_branches"."garage_customer_id"
      AND gc."garage_id" = "customer_branches"."garage_id"
      AND gc."owner_id" = NULLIF(current_setting('app.owner_id', true), '')::uuid
      AND gc."deleted_at" IS NULL
  ));

DROP POLICY owner_read ON "offers";
CREATE POLICY owner_read ON "offers" FOR SELECT TO gearva_app
  USING (EXISTS (
    SELECT 1 FROM "garage_customers" gc
    WHERE gc."garage_id" = "offers"."garage_id"
      AND gc."owner_id" = NULLIF(current_setting('app.owner_id', true), '')::uuid
      AND gc."deleted_at" IS NULL
      AND gc."marketing_opt_out" = false
      AND ("offers"."branch_id" IS NULL OR EXISTS (
        SELECT 1 FROM "customer_branches" cb
        WHERE cb."garage_customer_id" = gc."id" AND cb."branch_id" = "offers"."branch_id"
      ))
  ));

DROP POLICY owner_offer_images ON "files";
CREATE POLICY owner_offer_images ON "files" FOR SELECT TO gearva_app
  USING (EXISTS (
    SELECT 1 FROM "offers" o
    JOIN "garage_customers" gc ON gc."garage_id" = o."garage_id"
    WHERE o."image_file_id" = "files"."id"
      AND gc."owner_id" = NULLIF(current_setting('app.owner_id', true), '')::uuid
      AND gc."deleted_at" IS NULL
      AND gc."marketing_opt_out" = false
      AND (o."branch_id" IS NULL OR EXISTS (
        SELECT 1 FROM "customer_branches" cb
        WHERE cb."garage_customer_id" = gc."id" AND cb."branch_id" = o."branch_id"
      ))
  ));
