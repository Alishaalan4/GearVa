-- Step 7.17 (flow.md 1.1): staff of one branch see only that branch's customers.
-- customer_branches: the branches a customer belongs to (added there, or visited there).
-- notifications.branch_id: the branch a message is about, for the notification log.

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "branch_id" UUID;

-- CreateTable
CREATE TABLE "customer_branches" (
    "garage_customer_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "garage_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_branches_pkey" PRIMARY KEY ("garage_customer_id","branch_id")
);

-- CreateIndex
CREATE INDEX "customer_branches_branch_id_idx" ON "customer_branches"("branch_id");

-- CreateIndex
CREATE INDEX "notifications_garage_id_branch_id_created_at_idx" ON "notifications"("garage_id", "branch_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "customer_branches" ADD CONSTRAINT "customer_branches_garage_id_fkey" FOREIGN KEY ("garage_id") REFERENCES "garages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_branches" ADD CONSTRAINT "customer_branches_garage_id_garage_customer_id_fkey" FOREIGN KEY ("garage_id", "garage_customer_id") REFERENCES "garage_customers"("garage_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_branches" ADD CONSTRAINT "customer_branches_garage_id_branch_id_fkey" FOREIGN KEY ("garage_id", "branch_id") REFERENCES "branches"("garage_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_garage_id_branch_id_fkey" FOREIGN KEY ("garage_id", "branch_id") REFERENCES "branches"("garage_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written: fill both for the data that exists. Row security is forced on the table
-- owner (database.md 6), so it is lifted for these statements only and forced again below;
-- the migration is one transaction, so no other session ever sees it lifted.
ALTER TABLE "branches" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "garage_customers" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "visits" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "service_records" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "reminders" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "notifications" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "users" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" NO FORCE ROW LEVEL SECURITY;

-- Every branch the customer visited.
INSERT INTO "customer_branches" ("garage_customer_id", "branch_id", "garage_id")
SELECT DISTINCT v."garage_customer_id", v."branch_id", v."garage_id" FROM "visits" v;

-- The branch of the staff member who added them (the audit log knows who); for the owner
-- and managers of all branches, the main one, as from now on.
INSERT INTO "customer_branches" ("garage_customer_id", "branch_id", "garage_id")
SELECT DISTINCT gc."id", COALESCE(u."branch_id", main."id"), gc."garage_id"
FROM "audit_logs" a
JOIN "garage_customers" gc ON gc."id" = a."entity_id" AND gc."garage_id" = a."garage_id"
JOIN "users" u ON u."id" = a."actor_id" AND u."garage_id" = a."garage_id"
JOIN "branches" main ON main."garage_id" = gc."garage_id" AND main."is_main"
WHERE a."action" = 'customer.create' AND a."actor_type" = 'STAFF'
ON CONFLICT DO NOTHING;

-- Neither: the main branch.
INSERT INTO "customer_branches" ("garage_customer_id", "branch_id", "garage_id")
SELECT gc."id", b."id", gc."garage_id"
FROM "garage_customers" gc
JOIN "branches" b ON b."garage_id" = gc."garage_id" AND b."is_main"
WHERE NOT EXISTS (
  SELECT 1 FROM "customer_branches" cb WHERE cb."garage_customer_id" = gc."id"
);

-- Messages about a visit, or about a reminder (its id is in the dedupe key).
UPDATE "notifications" n SET "branch_id" = v."branch_id"
FROM "visits" v
WHERE n."ref_type" = 'visit' AND v."id" = n."ref_id" AND v."garage_id" = n."garage_id";

UPDATE "notifications" n SET "branch_id" = sr."branch_id"
FROM "reminders" r
JOIN "service_records" sr ON sr."id" = r."source_record_id"
WHERE n."dedupe_key" LIKE 'REMINDER:%'
  AND r."id"::text = split_part(n."dedupe_key", ':', 2)
  AND r."garage_id" = n."garage_id";

-- Other messages to a customer of exactly one branch.
UPDATE "notifications" n SET "branch_id" = one."branch_id"
FROM (
  SELECT gc."garage_id", gc."owner_id", MIN(cb."branch_id"::text)::uuid AS "branch_id"
  FROM "garage_customers" gc
  JOIN "customer_branches" cb ON cb."garage_customer_id" = gc."id"
  GROUP BY gc."garage_id", gc."owner_id"
  HAVING COUNT(*) = 1
) one
WHERE n."branch_id" IS NULL AND n."owner_id" = one."owner_id" AND n."garage_id" = one."garage_id";

ALTER TABLE "branches" FORCE ROW LEVEL SECURITY;
ALTER TABLE "garage_customers" FORCE ROW LEVEL SECURITY;
ALTER TABLE "visits" FORCE ROW LEVEL SECURITY;
ALTER TABLE "service_records" FORCE ROW LEVEL SECURITY;
ALTER TABLE "reminders" FORCE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;

-- A link is only added: a customer stays with every branch that served them.
GRANT SELECT, INSERT ON "customer_branches" TO gearva_app, gearva_platform;

-- RLS (database.md 6.2), output of `npm run rls:sql -w @gearva/database -- customer_branches`.
-- RLS: customer_branches
ALTER TABLE "customer_branches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "customer_branches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "customer_branches"
  USING (garage_id = NULLIF(current_setting('app.garage_id', true), '')::uuid)
  WITH CHECK (garage_id = NULLIF(current_setting('app.garage_id', true), '')::uuid);
CREATE POLICY platform_access ON "customer_branches" TO gearva_platform
  USING (true) WITH CHECK (true);
