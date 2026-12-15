-- Step 7.18 (flow.md 1.1): a customer of two branches has a file per branch.
-- customer_branches: the home branch uses the name, email and notes of garage_customers;
-- every other branch has its own here. vehicle_branches: the branches that see a car.

-- AlterTable
ALTER TABLE "customer_branches" ADD COLUMN     "email" TEXT,
ADD COLUMN     "is_home" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "name" TEXT,
ADD COLUMN     "notes" TEXT;

-- CreateTable
CREATE TABLE "vehicle_branches" (
    "vehicle_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "garage_id" UUID NOT NULL,
    "is_home" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_branches_pkey" PRIMARY KEY ("vehicle_id","branch_id")
);

-- CreateIndex
CREATE INDEX "vehicle_branches_branch_id_idx" ON "vehicle_branches"("branch_id");

-- AddForeignKey
ALTER TABLE "vehicle_branches" ADD CONSTRAINT "vehicle_branches_garage_id_fkey" FOREIGN KEY ("garage_id") REFERENCES "garages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_branches" ADD CONSTRAINT "vehicle_branches_garage_id_vehicle_id_fkey" FOREIGN KEY ("garage_id", "vehicle_id") REFERENCES "vehicles"("garage_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_branches" ADD CONSTRAINT "vehicle_branches_garage_id_branch_id_fkey" FOREIGN KEY ("garage_id", "branch_id") REFERENCES "branches"("garage_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written: fill both for the data that exists, with forced row security lifted for
-- these statements only (as in 20261215120000_customer_branches; one transaction).
ALTER TABLE "branches" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "users" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "garage_customers" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "customer_branches" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "vehicles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "visits" NO FORCE ROW LEVEL SECURITY;

-- The home branch: of whoever added the customer first (the main one for people of all
-- branches), else the main branch, else the first one.
WITH creator AS (
  SELECT DISTINCT ON (a."entity_id") a."entity_id" AS customer_id, u."branch_id"
  FROM "audit_logs" a
  JOIN "users" u ON u."id" = a."actor_id" AND u."garage_id" = a."garage_id"
  WHERE a."action" = 'customer.create' AND a."actor_type" = 'STAFF'
  ORDER BY a."entity_id", a."created_at"
), home AS (
  SELECT DISTINCT ON (cb."garage_customer_id") cb."garage_customer_id", cb."branch_id"
  FROM "customer_branches" cb
  JOIN "branches" b ON b."id" = cb."branch_id"
  LEFT JOIN creator c ON c.customer_id = cb."garage_customer_id"
  ORDER BY cb."garage_customer_id", (c."branch_id" IS NOT DISTINCT FROM cb."branch_id") DESC,
           b."is_main" DESC, cb."created_at", b."code"
)
UPDATE "customer_branches" cb SET "is_home" = true
FROM home
WHERE home."garage_customer_id" = cb."garage_customer_id" AND home."branch_id" = cb."branch_id";

-- The other branches keep the name; the email and notes stay with the home branch.
UPDATE "customer_branches" cb SET "name" = gc."name"
FROM "garage_customers" gc
WHERE gc."id" = cb."garage_customer_id" AND NOT cb."is_home";

-- Cars: the branches they visited,
INSERT INTO "vehicle_branches" ("vehicle_id", "branch_id", "garage_id")
SELECT DISTINCT v."vehicle_id", v."branch_id", v."garage_id" FROM "visits" v;

-- the branch of whoever added them (the customer's home for people of all branches),
INSERT INTO "vehicle_branches" ("vehicle_id", "branch_id", "garage_id")
SELECT DISTINCT ve."id", cb."branch_id", ve."garage_id"
FROM "audit_logs" a
JOIN "vehicles" ve ON ve."id" = a."entity_id" AND ve."garage_id" = a."garage_id"
JOIN "users" u ON u."id" = a."actor_id" AND u."garage_id" = a."garage_id"
JOIN "customer_branches" cb ON cb."garage_customer_id" = ve."garage_customer_id"
  AND (cb."branch_id" = u."branch_id" OR (u."branch_id" IS NULL AND cb."is_home"))
WHERE a."action" = 'vehicle.create' AND a."actor_type" = 'STAFF'
ON CONFLICT DO NOTHING;

-- or else the customer's home branch.
INSERT INTO "vehicle_branches" ("vehicle_id", "branch_id", "garage_id")
SELECT ve."id", cb."branch_id", ve."garage_id"
FROM "vehicles" ve
JOIN "customer_branches" cb ON cb."garage_customer_id" = ve."garage_customer_id" AND cb."is_home"
WHERE NOT EXISTS (SELECT 1 FROM "vehicle_branches" vb WHERE vb."vehicle_id" = ve."id");

-- A car's home: of whoever added it, else the customer's home, else the first one. The
-- notes on the car stay with it.
WITH creator AS (
  SELECT DISTINCT ON (a."entity_id") a."entity_id" AS vehicle_id, u."branch_id"
  FROM "audit_logs" a
  JOIN "users" u ON u."id" = a."actor_id" AND u."garage_id" = a."garage_id"
  WHERE a."action" = 'vehicle.create' AND a."actor_type" = 'STAFF'
  ORDER BY a."entity_id", a."created_at"
), home AS (
  SELECT DISTINCT ON (vb."vehicle_id") vb."vehicle_id", vb."branch_id"
  FROM "vehicle_branches" vb
  JOIN "vehicles" ve ON ve."id" = vb."vehicle_id"
  JOIN "branches" b ON b."id" = vb."branch_id"
  LEFT JOIN "customer_branches" cb
    ON cb."garage_customer_id" = ve."garage_customer_id" AND cb."branch_id" = vb."branch_id"
  LEFT JOIN creator c ON c.vehicle_id = vb."vehicle_id"
  ORDER BY vb."vehicle_id", (c."branch_id" IS NOT DISTINCT FROM vb."branch_id") DESC,
           COALESCE(cb."is_home", false) DESC, b."is_main" DESC, b."code"
)
UPDATE "vehicle_branches" vb SET "is_home" = true
FROM home WHERE home."vehicle_id" = vb."vehicle_id" AND home."branch_id" = vb."branch_id";

ALTER TABLE "branches" FORCE ROW LEVEL SECURITY;
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
ALTER TABLE "garage_customers" FORCE ROW LEVEL SECURITY;
ALTER TABLE "customer_branches" FORCE ROW LEVEL SECURITY;
ALTER TABLE "vehicles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "visits" FORCE ROW LEVEL SECURITY;

-- One home each, and a branch that is not the home always has its own name.
CREATE UNIQUE INDEX "customer_branches_one_home" ON "customer_branches"("garage_customer_id") WHERE "is_home";
CREATE UNIQUE INDEX "vehicle_branches_one_home" ON "vehicle_branches"("vehicle_id") WHERE "is_home";
ALTER TABLE "customer_branches" ADD CONSTRAINT "customer_branches_own_name_check" CHECK ("is_home" OR "name" IS NOT NULL);

-- Only the branch's own file may change; a link never moves and is never removed.
GRANT UPDATE ("name", "email", "notes") ON "customer_branches" TO gearva_app, gearva_platform;
GRANT SELECT, INSERT, UPDATE ("notes") ON "vehicle_branches" TO gearva_app, gearva_platform;

-- RLS (database.md 6.2), output of `npm run rls:sql -w @gearva/database -- vehicle_branches`.
-- RLS: vehicle_branches
ALTER TABLE "vehicle_branches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vehicle_branches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "vehicle_branches"
  USING (garage_id = NULLIF(current_setting('app.garage_id', true), '')::uuid)
  WITH CHECK (garage_id = NULLIF(current_setting('app.garage_id', true), '')::uuid);
CREATE POLICY platform_access ON "vehicle_branches" TO gearva_platform
  USING (true) WITH CHECK (true);
