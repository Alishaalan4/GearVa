# Gearva — Database design

PostgreSQL 16+, managed with Prisma 7 in `packages/database`. This file describes the data model, the tenant-isolation design, and the rules the schema must enforce. It is the source for `schema.prisma`. Behavior that uses these tables is described in `flow.md`.

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Table / column names | Prisma models are `PascalCase` / `camelCase`, mapped with `@@map` / `@map` to `snake_case` plural tables (`garage_customers`, `garage_id`) |
| IDs | UUID v7: `id String @id @default(uuid(7)) @db.Uuid` |
| Timestamps | `createdAt`, `updatedAt` on every table, `timestamptz`, stored in UTC |
| Money | Integer **cents** (`Int`), currency USD. Column suffix `Cents`. Never `Float`/`Decimal` for money |
| Distance | Integer **km** (`Int`), column suffix `Km`. Miles only at the display edge (1 mi = 1.609344 km) |
| Phone numbers | E.164 string (`+9613123456`), normalized before save with `phoneSchema` / `normalizePhone` from `packages/contracts` (libphonenumber-js; a number without a country code is read as Lebanese). Invalid numbers are refused |
| Plates | Store `plate` (as typed) and `plateNormalized` (uppercase, Arabic-Indic digits as ASCII, no spaces or dashes; `normalizePlate` in `packages/contracts`) for search and uniqueness |
| Enums | Prisma enums, listed in section 5 |
| Deletion | Invoices, payments, service records and audit rows are **never deleted**. Garages, customers and vehicles use soft delete (`deletedAt`) |
| Tenant column | Every tenant table has `garageId` (`garage_id`), `NOT NULL`, indexed, with a foreign key to `garages`. One exception: `audit_logs.garageId` is nullable for admin/system actions that belong to no garage (see 4.6) |
| Forward references | A column that points to a table built in a later phase is created as a plain `uuid` column with **no foreign key**; the FK is added in the migration that creates the target table (see section 10) |

---

## 2. Table groups

| Group | Tables | Tenant (`garage_id`)? | RLS |
|---|---|---|---|
| Platform | `admin_users`, `admin_access_logs`, `sessions`, `system_settings`, `subscription_payments`, `garage_applications`, `owners`, `device_tokens`, `announcements` | No | No (only reachable from admin/auth code). Exception (step 5.1): `subscription_payments`, `admin_access_logs` and `garage_applications` carry a `garage_id`, so they also get the tenant policy as a second guard, and are listed in `tenant-tables.ts`; `gearva_app` has no right on them at all |
| Tenant root | `garages` | It is the tenant (`id`) | Yes, `id = app.garage_id` |
| Tenant data | `garage_settings`, `branches`, `users`, `garage_customers`, `customer_branches`, `vehicle_branches`, `vehicles`, `service_types`*, `suggestions`, `visits`, `service_records`, `reminders`, `invoices`, `invoice_items`, `invoice_counters`, `payments`, `offers`, `notifications`, `files`, `audit_logs`, `offer_views`, `announcement_garages`, `announcement_dismissals` | Yes | Yes |

\* `service_types` holds global defaults (`garage_id IS NULL`, readable by everyone, managed by admin) and garage overrides (`garage_id` set). See its special policy below. `owners` is a platform table with one exception: garage code reads the owners of its own customers (section 6.6).

---

## 3. Entity relationship overview

```mermaid
erDiagram
  Garage ||--o{ Branch : has
  Garage ||--|| GarageSettings : has
  Garage ||--o{ User : employs
  Garage ||--o{ GarageCustomer : serves
  Owner  ||--o{ GarageCustomer : "is linked as"
  GarageCustomer ||--o{ Vehicle : owns
  Vehicle ||--o{ Visit : has
  Branch ||--o{ Visit : "happens at"
  Visit  ||--o{ ServiceRecord : contains
  ServiceType ||--o{ ServiceRecord : classifies
  Visit  ||--o| Invoice : "produces"
  Invoice ||--o{ InvoiceItem : lists
  Invoice ||--o{ Payment : "is paid by"
  Offer  ||--o{ Invoice : "discounts"
  ServiceRecord ||--o{ Reminder : "schedules"
  Vehicle ||--o{ Reminder : "is reminded for"
  Garage ||--o{ SubscriptionPayment : pays
  Garage ||--o{ Notification : receives
```

Key idea: **an `Owner` is global (one per phone number). A `GarageCustomer` is the per-garage link between a garage and an owner.** Vehicles, visits, invoices and notes all hang off the garage-side records, so a garage never sees another garage's data, while the owner app can still combine histories through `ownerId`.

---

## 4. Tables

Legend: **PK** primary key, **FK** foreign key, **U** unique, `?` nullable. All tables also have `createdAt`/`updatedAt` unless noted. Tenant tables include `garageId` (FK to `garages`) even when not repeated below.

### 4.1 Platform tables (no `garage_id`)

#### `admin_users`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| email | text U | |
| passwordHash | text | argon2id |
| name | text | |
| role | AdminRole | `SUPER_ADMIN`, `ADMIN` |
| totpSecretEnc | text? | encrypted TOTP secret |
| totpEnabled | bool | 2FA is optional (default false); when true, login also needs a TOTP or recovery code |
| recoveryCodesHash | text[] | |
| isActive | bool | |
| lastLoginAt | timestamptz? | |

#### `sessions`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| subjectType | SubjectType | `STAFF`, `ADMIN`, `OWNER` |
| subjectId | uuid | id in `users` / `admin_users` / `owners` |
| refreshTokenHash | text U | rotated on every refresh |
| userAgent, ip | text? | |
| expiresAt | timestamptz | |
| revokedAt | timestamptz? | |

#### `owners` (global car-owner accounts)
Not a tenant table, but garage code may read the owners linked to its own customers and create them only through `find_or_create_owner()` (section 6.6).

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| phone | text? U | E.164, or null for someone garages know only by email (step 7.23). A person signs in with the phone or the email |
| name | text | name given by the first garage that added them |
| email | text? U | the owner's own email, the owner app login (Phase 6); set by a garage's invite (flow.md 2.4), lower case (a CHECK enforces it). Garages' contact emails stay on `garage_customers` |
| locale | text | `ar` or `en`, used for invoices and notifications |
| passwordHash | text? | argon2id; null until the owner sets it (step 6.1) |
| inviteTokenHash | text? U | SHA-256 of the one-time set-password link, for the invite (7 days) and a reset (24 hours) |
| inviteExpiresAt | timestamptz? | |
| passwordSetAt | timestamptz? | when the password was last set |
| lastLoginAt | timestamptz? | null means the app was never used |

The login columns came in step 6.1 (decision 2026-11-15, flow.md 2.4). Garage code changes them only through `find_or_create_owner()` and `set_owner_contact()` (section 6.6). Deleting the app account clears `email`, `passwordHash` and the token, and removes the sessions and device tokens.

`owner_otps` (phone + one-time code) was planned for Phase 6 but never created: the login is email + password since 2026-10-29.

#### `device_tokens` (step 6.4)
`id`, `ownerId` FK (cascade), `token` U (the Firebase Cloud Messaging registration token), `platform` (`ios`/`android`, CHECK), `lastSeenAt`. Removed by the app before logout, on account deletion, and when FCM reports the token dead. A token registered again by another owner moves to that owner; an owner keeps the 10 most recently seen. A platform table: only `gearva_platform` has rights (the API's owner code, like `sessions`), no RLS.

#### `subscription_payments`
Append-only (step 5.1): `gearva_platform` has `SELECT, INSERT` only, like `payments`. Checks: amount above 0, extra branches 0 or more, new expiry date not before the period start.

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| amountCents | int | |
| method | PaymentMethod | `CASH`, `CARD` |
| paidAt | timestamptz | |
| periodStart / newExpiryDate | date | the new expiry date set by this payment |
| extraBranches | int | extra branches included in this payment |
| recordedById | uuid FK | admin user |
| note | text? | |

#### `sessions`: view as garage (step 5.5)
`viewAsGarageId` (uuid? FK `garages`): set only on an admin's read-only "view as garage" session (flow.md 11.3), which lasts an hour and is never refreshed. A check allows it only when `subjectType = ADMIN`.

#### `admin_access_logs`
Append-only. `id`, `adminId` FK, `garageId` FK, `action` (`VIEW_AS_GARAGE_START`, `VIEW_AS_GARAGE_END`, `RECORD_VIEWED`), `path`, `ip`, `createdAt`. Every time an admin opens a garage's data, a row is written.

#### `garage_applications` (Phase 5, flow.md 11.6)
A garage asking to join from the public website. A platform table (only `gearva_platform`, `SELECT, INSERT, UPDATE`). Checks: 1 to 50 branches; `APPROVED` needs `garageId`, `REJECTED` needs `rejectReason`.

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageName, ownerName | text | |
| email | text | lower case |
| phone | text | E.164 |
| city | text | city or area |
| branchCount | int | 1 or more |
| message | text? | |
| status | ApplicationStatus | `NEW`, `APPROVED`, `REJECTED` |
| reviewedById | uuid? FK | admin user |
| reviewedAt | timestamptz? | |
| rejectReason | text? | |
| garageId | uuid? FK | the garage created on approval |
| ip | text? | for rate limiting and abuse checks |
| createdAt / updatedAt | timestamptz | |

#### `system_settings`
Key/value (`key` PK, `value` jsonb, `updatedById?` admin, `updatedAt`). `gearva_platform` reads and writes it (never deletes); `gearva_app` may read it, as it is global configuration like the default service types (step 5.1). Examples (until then, the reminder values are constants in `contracts`, flow.md 9): `reminder.daytimeStart`, `reminder.daytimeEnd`, `reminder.maxPerGaragePerMonth`, `invoice.defaultTemplate`, `subscription.defaultPriceCents`, `subscription.extraBranchPriceCents`, `trial.days`, `usage.defaultDailyKm`, `applications.alertEmail` (step 7.1: the address emailed for each new garage application; empty = none).

### 4.2 Tenant root and settings

#### `garages`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | the tenant id |
| name | text | business name |
| email | text | |
| phone | text | |
| locationText | text | |
| timezone | text | default `Asia/Beirut` |
| defaultLocale | text | `ar` / `en` |
| status | GarageStatus | `TRIAL`, `ACTIVE`, `EXPIRED`, `SUSPENDED` |
| isPaid | bool | the admin-set paid flag |
| trialEndsAt | timestamptz? | |
| expiresAt | timestamptz? | subscription end; lock when in the past |
| suspendedAt / suspendedReason | timestamptz? / text? | |
| createdByAdminId | uuid FK | |
| lastLoginAt | timestamptz? | denormalized for the admin "inactive garages" list |
| deletedAt | timestamptz? | soft delete |

The branch count is derived from active `branches` rows (extra branches are billed separately, so the admin sees `COUNT(branches) - 1`).

#### `garage_settings` (1:1 with garage, `garageId` is PK)
`logoFileId?` (FK to `files`, added in the Phase 3 migration), `brandColor` (default `#111827`), `invoiceNumberFormat` (default `{BRANCH}-{YYYY}-{SEQ:4}`), `termsText?`, `autoSendInvoice` bool (default false), `showLbp` bool (default false), `lbpRate` int? (LBP per 1 USD, display only), `vatEnabled` bool (default false), `vatRatePercent` numeric(5,2)?, `vatNumber?`, `paymentReminderDays` int?, `reminderLeadKm` int (default 500; not used since step 7.28, when it became 500 km in every garage: `REMINDER_LEAD_KM` in `contracts`), `reminderLeadDays` int (default 7), `defaultDailyKm` int?, `invoiceEditWindow` (default `SAME_DAY`), `monthlyReminderEnabled` bool (default false, added in Phase 4, flow.md 9.2). Since step 7.4 the reminder settings (`reminderLeadDays`, `monthlyReminderEnabled`) are changed only by Gearva's super admins (admin API, platform role); the garage API no longer exposes them.

`invoiceEditWindow` is added in the Phase 3 migration, together with its enum, because its possible values are defined by the invoice edit rules (flow.md section 7.5). All other columns exist from Phase 1.

#### `branches`
`id`, `garageId`, `name`, `code` (e.g. `BR1`, **U** per garage), `address?`, `phone?`, `isMain` bool, `isActive` bool.

Branches are added and switched on or off by Gearva's admins only (flow.md 11.7, decision 2026-11-16); the garage owner edits name, address and phone. A branch with active staff cannot be deactivated (`BRANCH_HAS_STAFF`): the owner moves or deactivates them first, because work is recorded per branch. An active staff member can never be placed in, or reactivated into, an inactive branch (`BRANCH_INACTIVE`). The main branch is never deactivated (`MAIN_BRANCH_REQUIRED`).

#### `users` (garage staff)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| branchId | uuid? FK | null means access to all branches (owner/manager) |
| email | text? U | lower case, globally unique |
| phone | text? U | E.164, globally unique (step 7.24). Staff sign in with the email or the phone; a CHECK requires at least one |
| passwordHash | text? | null until the invite is accepted |
| name | text | |
| role | StaffRole | `OWNER`, `MANAGER`, `MECHANIC`, `RECEPTIONIST` |
| locale | text | |
| isActive | bool | |
| inviteTokenHash / inviteExpiresAt | text? / timestamptz? | invite and password-reset link |
| lastLoginAt | timestamptz? | |

Each garage has exactly one `OWNER` created by the admin when the garage is created. Credential lookup at login happens before a tenant context exists, so the auth module reads `users` by email or phone through the platform DB role (section 6).

### 4.3 Customers and vehicles

#### `garage_customers`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| ownerId | uuid FK | find-or-create `owners` by phone when adding |
| name | text | the garage's own name for the customer |
| notes | text? | private to this garage |
| inviteSentAt | timestamptz? | the app invites of before step 7.23 |
| phoneKnown | bool | false when this garage added the person by email and never entered the phone, which is then not shown (step 7.23). `customer_branches` has the same for a branch with its own file |
| email | text? | the garage's own contact email for the customer, used for reminders (flow.md 9). Added in Phase 4 (decision 2026-11-05). Kept per garage, not on `owners`, so one garage can neither see nor overwrite the email another garage entered |
| remindersOptOut / marketingOptOut | bool | honored by every channel |
| deletedAt | timestamptz? | |
| **U** | (garageId, ownerId) | one link per garage and owner |

#### `customer_branches` (step 7.17)
`garageCustomerId` + `branchId` (PK), `garageId`, `isHome`, `name?`, `email?`, `notes?`, `createdAt`. The branches a customer belongs to: where they were added and where they visited. Staff of one branch see only its customers (flow.md 1.1). Garage-scoped foreign keys to `garage_customers` and `branches`; `SELECT`, `INSERT` and `UPDATE` of the branch's own `name`, `email` and `notes` only, so a link is never removed. **Home branch** (`isHome`, exactly one, a partial unique index): uses the name, email and notes of `garage_customers`; any other branch has its own here (step 7.18; a CHECK requires its name). Its migration filled it from the visits and from who added the customer (audit log), else the main branch.

The phone number lives on `owners`. Searching a garage's customers by phone joins `owners` and is always scoped through `garage_customers`, so a garage can never browse the global owners table.

#### `vehicles`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| garageCustomerId | uuid FK | |
| ownerId | uuid FK | denormalized from the customer, used by the owner app |
| plate / plateNormalized | text | |
| make / model | text | normalized through `suggestions` |
| year | int? | |
| distanceUnit | DistanceUnit | `KM` or `MI` display unit for this car |
| currentKm | int | last recorded odometer, in km |
| lastOdometerAt | timestamptz? | when `currentKm` was recorded |
| avgDailyKm | numeric(7,2)? | recalculated after each visit (flow.md section 5) |
| notes | text? | |
| deletedAt | timestamptz? | |
| **U** (partial) | (garageId, plateNormalized) where deletedAt is null | |

#### `vehicle_branches` (step 7.18)
`vehicleId` + `branchId` (PK), `garageId`, `isHome`, `notes?`, `createdAt`. The branches that see a car: where it was added and where it visited (flow.md 1.1). The home branch uses `vehicles.notes`; any other has its own here. Same keys and grants as `customer_branches`.

### 4.4 Services, visits, records

#### `service_types`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid? FK | null = global default (managed in V2); set = garage override, or a service only this garage offers (step 7.28: `code` starts with `OWN_`, flow.md 11.4) |
| code | text | `OIL_CHANGE`, `WHEELS`, `STEERING_OIL`, `TRANSMISSION_OIL`, `DIFFERENTIAL_OIL`, `GEAR_OIL`, `BATTERY`, `ENGINE`, `BRAKES`, `AC`, `OTHER` |
| nameAr / nameEn | text | |
| defaultIntervalKm | int? | null = time-based only |
| defaultIntervalMi | int? | editable separately from km, per the spec |
| defaultIntervalMonths | int? | time fallback |
| detailKey | text? | which Zod schema validates `ServiceRecord.details` (`oil`, `wheels`, `battery`, `brakes`, `ac`); null = no extra fields (`ENGINE`, `OTHER`). The fluid changes (steering, transmission, differential, gear oil) use `oil` |
| sortOrder | int | |
| isActive | bool | |
| **U** | (garageId, code) with global rows treated as distinct (use two partial unique indexes) | |

Special RLS: `SELECT` allowed when `garage_id IS NULL OR garage_id = app.garage_id`; `INSERT/UPDATE/DELETE` only for `garage_id = app.garage_id`. When a garage edits a default, an override row is created. Lookup order: garage override, then global default.

**Starting values for the seed (confirmed by the user 2026-10-23; garages can override):**

| Code | km | miles | months |
|---|---|---|---|
| OIL_CHANGE | 5000 | 3600 | 6 |
| WHEELS (rotation) | 10000 | 6000 | 6 |
| STEERING_OIL | 40000 | 25000 | 24 |
| TRANSMISSION_OIL | 60000 | 40000 | 36 |
| DIFFERENTIAL_OIL | 60000 | 40000 | 36 |
| GEAR_OIL | 40000 | 25000 | 24 |
| BRAKES | 30000 | 20000 | 12 |
| BATTERY | none | none | 24 |
| AC | none | none | 12 |
| ENGINE | none | none | none |
| OTHER | none | none | none |

#### `suggestions` (per-garage autocomplete)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| field | SuggestionField | `OIL_BRAND`, `OIL_GRADE`, `FILTER_BRAND`, `BATTERY_BRAND`, `TIRE_BRAND`, `BRAKE_PAD_BRAND`, `SERVICE_NAME`, `VEHICLE_MAKE`, `VEHICLE_MODEL` |
| value | text | display value as first typed ("Castrol") |
| valueNormalized | text | lowercase, trimmed, collapsed spaces |
| useCount | int | most-used appear first |
| lastUsedAt | timestamptz | |
| **U** | (garageId, field, valueNormalized) | prevents "Castrol" vs "castrol" duplicates |

Prefix search uses the unique index: it narrows to one garage and field (a few dozen values), and the prefix filter runs on those. A separate `text_pattern_ops` index was dropped in step 2.1: Prisma cannot describe it, so every later migration would try to remove it.

#### `visits`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId, branchId | uuid FK | |
| vehicleId | uuid FK | |
| garageCustomerId | uuid FK | |
| ownerId | uuid FK | denormalized |
| mechanicId | uuid FK | the logged-in user who opened it |
| status | VisitStatus | `IN_PROGRESS`, `WAITING_FOR_PARTS`, `DONE` |
| odometerKm | int | in km |
| openedAt | timestamptz | |
| finishedAt | timestamptz? | set by "Finish visit" (from Phase 3 it also creates the invoice, flow.md 4.2) |
| notes | text? | |

A finished visit is locked: its records can only change through the invoice edit rules in flow.md.

#### `service_records`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId, branchId | uuid FK | |
| visitId | uuid FK | |
| vehicleId | uuid FK | |
| ownerId | uuid FK | denormalized |
| serviceTypeId | uuid FK | |
| customName | text? | used when the type is `OTHER` |
| performedAt | timestamptz | |
| odometerKm | int | km at service time |
| quantity | numeric(8,2) | default 1 |
| unitPriceCents | int | |
| totalCents | int | quantity x unit price, rounded to the nearest cent with halves up (`lineTotalCents` in `packages/contracts`, integer math; decided 2026-10-24, first-review item 10) |
| laborCents / partsCents | int? | optional split |
| mechanicId | uuid FK | from the logged-in user |
| notes | text? | |
| details | jsonb | service-specific fields, validated by the schema named in `serviceTypes.detailKey` |
| warrantyUntil | date? | |
| recommendedNote | text? | e.g. "brake pads at 30%, check in 3 months" |
| recommendedAfterMonths | int? | can become a reminder |
| nextDueKm / nextDueDate | int? / date? | computed on save (flow.md section 6) |

`details` shapes (all optional fields unless stated):
- `oil`: `{ brand, grade, filterBrand, liters, filterChanged }`
- `wheels`: `{ tireBrand, tireSize, alignment, balancing, rotation }`
- `battery`: `{ brand, amps, warrantyMonths }`
- `brakes`: `{ position: "FRONT" | "REAR", part: "PADS" | "DISCS", padBrand }`
- `ac`: `{ gasRefill, filterChanged, compressor }`

Paid / not paid is **not** stored here. Payment lives on the invoice (one active invoice per visit, which can have several payments), and the UI derives the paid state from the invoice.

#### `reminders`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| vehicleId | uuid FK | |
| ownerId | uuid FK | |
| serviceTypeId | uuid? FK | |
| sourceRecordId | uuid FK | the record that created it |
| kind | ReminderKind | `SERVICE_DUE`, `WARRANTY_END`, `RECOMMENDED_NEXT` |
| nextDueKm | int? | in km |
| nextDueDate | date? | time fallback |
| status | ReminderStatus | `ACTIVE`, `SENT`, `COMPLETED`, `CANCELLED` |
| notifyCount | int | |
| lastNotifiedAt | timestamptz? | |

Saving a new record for the same vehicle and service type marks the previous `ACTIVE` or `SENT` reminder `COMPLETED` and creates a new `ACTIVE` one.

### 4.5 Invoices and payments

#### `invoice_counters`
`garageId`, `branchId`, `year` int, `lastNumber` int. **PK** (branchId, year). Used for gap-free numbering.

#### `invoices`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId, branchId | uuid FK | |
| visitId | uuid FK | one visit = one active invoice (partial unique index, see below). A cancelled invoice keeps its visit, and the reissued invoice points back to it through `replacesInvoiceId` |
| garageCustomerId, ownerId, vehicleId | uuid FK | |
| number | text | e.g. `BR1-2026-0001`, **U** (garageId, number) |
| seq / year | int | the numeric parts |
| status | InvoiceStatus | `UNPAID`, `PARTIALLY_PAID`, `PAID`, `CANCELLED` |
| issuedAt | timestamptz | |
| locale | text | follows the customer (`owners.locale`) |
| subtotalCents | int | |
| discountType | DiscountType? | `AMOUNT`, `PERCENT` |
| discountValue | int? | cents or percent |
| discountCents | int | resulting discount |
| vatRatePercent | numeric(5,2)? | the rate at issue time; an edit keeps it even if the garage's rate changed |
| vatCents | int | 0 unless VAT is on |
| totalCents | int | |
| paidCents | int | maintained inside the payment transaction |
| remainingCents | int | `totalCents - paidCents` |
| laborCents / partsCents | int? | |
| offerId | uuid? FK | the offer used |
| nextServiceKm / nextServiceDate | int? / date? | the earliest due of the visit |
| warrantyText | text? | |
| termsSnapshot | text? | garage terms at issue time |
| customerSnapshot / vehicleSnapshot / garageSnapshot | jsonb | name, phone, plate, make, model, year, odometer, garage header, so the invoice never changes if master data changes |
| qrToken | text U | optional QR verification token |
| pdfFileId | uuid? FK | cached PDF |
| cancelledAt / cancelReason / cancelledById | timestamptz? / text? / uuid? | reason is required to cancel |
| replacesInvoiceId | uuid? FK | the cancelled invoice this one replaces |
| createdById / lastEditedById | uuid FK / uuid? FK | `lastEditedById` stays empty until the first edit |

`visitId` uniqueness: to allow reissue after cancel, make the unique index **partial**: `UNIQUE (visitId) WHERE status <> 'CANCELLED'`.

#### `invoice_items`
`id`, `garageId`, `invoiceId` FK, `serviceRecordId?` FK, `description` (service name in the invoice language), `brand?`, `grade?`, `quantity` numeric(8,2), `unitPriceCents`, `totalCents`, `position` int. Copied from service records when the invoice is created.

#### `payments`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| invoiceId | uuid FK | |
| amountCents | int | `> 0` |
| method | PaymentMethod | `CASH`, `CARD` |
| paidAt | timestamptz | |
| receivedById | uuid FK | |
| note | text? | |

Payments are append-only. Rule: `SUM(payments.amountCents) = invoices.paidCents`, enforced in the service inside one transaction and covered by a test.

### 4.6 Offers, notifications, files, audit

#### `offers`
`id`, `garageId`, `branchId?` (garage-scoped FK to `branches`; null = the whole garage, step 7.27), `title`, `body`, `imageFileId?`, `discountType`, `discountValue`, `startsAt`, `expiresAt?`, `target` (`ALL`, `OVERDUE`, `INACTIVE_6M`), `isActive`, `createdById`. Redemptions are counted from `invoices.offerId`. The table is created in the Phase 3 migration (with the invoices). The offer screens and the owner app's offers are built in step 6.5 (`target` is always `ALL` until targeting, Phase 7); sending in step 7.27, as `OFFER` notifications with `refType` `offer` (flow.md 10).

#### `offer_views` (step 6.5)
`id`, `garageId`, `offerId` (garage-scoped FK to `offers`), `ownerId` FK, `viewedAt`; **U** (`offerId`, `ownerId`): an owner who opened an offer in the app, counted once (flow.md 10). A tenant table (RLS, listed in `tenant-tables.ts`), append-only (`SELECT, INSERT` only). In the owner context, `owner_record_view` lets an owner add their own row for a garage where they are a live customer who has not turned offers off.

#### `notifications` (log and in-app inbox in one table)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| ownerId | uuid? FK | recipient owner (customer). The table is created in Phase 1 before `owners` exists, so the FK is added in the Phase 2 migration |
| userId | uuid? FK | recipient staff member, for in-app staff notices |
| channel | NotificationChannel | `EMAIL`, `IN_APP`, `PUSH`, `WHATSAPP` |
| type | NotificationType | `SERVICE_REMINDER`, `MONTHLY_REMINDER`, `INVOICE`, `OFFER`, `INVITE`, `CAR_READY`, `WARRANTY_END`, `PAYMENT_REMINDER`, `ANNOUNCEMENT` (step 5.10: a message from Gearva to a garage owner, `refType` `announcement`), `MESSAGE` (step 7.10: a WhatsApp message staff sent themselves, flow.md 9.7) |
| branchId | uuid? FK | the branch it is about (step 7.17); null = the whole garage. A manager of one branch sees only its messages |
| template | text | |
| locale | text | |
| recipient | text? | email, phone or token used |
| payload | jsonb | template data. `garage-message` (step 7.26) holds the words staff sent, shown only to the customer |
| status | NotificationStatus | `QUEUED`, `SENT`, `DELIVERED`, `FAILED`, `SKIPPED` |
| error | text? | failure reason |
| dedupeKey | text | **U** (garageId, dedupeKey) prevents duplicates |
| scheduledFor / sentAt / deliveredAt | timestamptz? | |
| readAt | timestamptz? | for `IN_APP` |
| refType / refId | text? / uuid? | e.g. `reminder`, `invoice`, `offer` |

Dedupe key examples: `REMINDER:{reminderId}:{round}:EMAIL` and `REMINDER:{reminderId}:{round}:WHATSAPP` (flow.md 9.1, 9.5), `MONTHLY_REMINDER:{garageCustomerId}:2026-10`, `INVOICE:{invoiceId}:EMAIL`, `INVITE:{userId}:{issuedAtMs}`, `PASSWORD_RESET:{userId}:{issuedAtMs}`.

Invite and password-reset emails use type `INVITE` with templates `staff-invite` and `password-reset`. **Their `payload` holds the one-time set-password link**, so no screen may show `payload` (the Phase 4 notification log shows type, channel, recipient, status and error only); otherwise a manager could open the owner's reset link. A link sent by WhatsApp (step 7.24) is not in the row at all.

#### `files`
`id`, `garageId`, `kind` (`LOGO`, `SERVICE_PHOTO`, `INVOICE_PDF`, `OFFER_IMAGE`), `storageKey`, `mimeType`, `sizeBytes`, `serviceRecordId?`, `createdById`. Photos belong to a service record. Access is always through the API, which checks the staff member's role and branch and sends the bytes itself; a storage link is never given out. An invoice keeps one PDF file, overwritten when regenerated.

#### `audit_logs` (append-only, `createdAt` only, no `updatedAt`)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid? FK | the garage the action touched. `NULL` only for admin/system actions that touch no garage (admin login, admin user changes, system settings) |
| actorType | ActorType | `STAFF`, `ADMIN`, `OWNER`, `SYSTEM` |
| actorId | uuid? | |
| action | text | `customer.view`, `invoice.cancel`, `invoice.reprint`, `invoice.edit`, `payment.create`, ... |
| entityType / entityId | text / uuid? | |
| before / after | jsonb? | for edits |
| ip / userAgent | text? | |

The runtime role has `INSERT` and `SELECT` only on this table (no `UPDATE`/`DELETE`). The normal tenant policy applies, so rows with `garage_id IS NULL` are invisible to `gearva_app` (`NULL = x` never matches). The admin module writes and reads its own rows (including the `NULL` ones) through `gearva_platform`. Staff login attempts that fail before a garage is known are not audit rows; they are covered by rate limiting.

Super admins read every row on the admin Audit log page (flow.md 11.10, step 5.10). When a response has no `id`, the interceptor records the last id of the route that is not `:garageId` as `entityId` (the person or record acted on).

### 4.7 Messages from Gearva (step 5.10, flow.md 11.9)

#### `announcements` (platform, no `garage_id`)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| title | text | 3 to 120 characters, as the admin wrote it |
| body | text | 3 to 2000 characters |
| showUntil | timestamptz? | the banner shows until then; `NULL` = until each person closes it. "Take the banner down" sets it to now |
| emailSent | bool | whether owners were emailed |
| sentById | uuid FK | `admin_users` |
| createdAt / updatedAt | timestamptz | |

`gearva_platform` reads, adds and updates (only `show_until`); nothing is deleted. `gearva_app` may only `SELECT`, through the policy `announcement_read`: a row is visible when an `announcement_garages` row links it to the current garage.

#### `announcement_garages` (tenant, append-only)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| announcementId | uuid FK | |
| createdAt | timestamptz | |

Unique `(announcement_id, garage_id)`; index `(garage_id, created_at DESC)`. Written once when the message is sent (the garages matching the audience at that moment). `gearva_app`: `SELECT` only.

#### `announcement_dismissals` (tenant, append-only)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| garageId | uuid FK | |
| announcementId | uuid FK | |
| userId | uuid FK | the staff member who closed the banner |
| dismissedAt | timestamptz | |

Unique `(announcement_id, user_id)`. Garage-scoped foreign keys (section 6.6): `(garage_id, user_id)` → `users(garage_id, id)` and `(announcement_id, garage_id)` → `announcement_garages`, so a person closes only a message their own garage received. `gearva_app`: `SELECT`, `INSERT`.

---

## 5. Enums

```
GarageStatus        TRIAL | ACTIVE | EXPIRED | SUSPENDED
StaffRole           OWNER | MANAGER | MECHANIC | RECEPTIONIST
AdminRole           SUPER_ADMIN | ADMIN
SubjectType         STAFF | ADMIN | OWNER
ActorType           STAFF | ADMIN | OWNER | SYSTEM
DistanceUnit        KM | MI
VisitStatus         IN_PROGRESS | WAITING_FOR_PARTS | DONE
InvoiceStatus       UNPAID | PARTIALLY_PAID | PAID | CANCELLED
PaymentMethod       CASH | CARD
DiscountType        AMOUNT | PERCENT
InvoiceEditWindow   SAME_DAY
FileKind            LOGO | SERVICE_PHOTO | INVOICE_PDF | OFFER_IMAGE
ReminderKind        SERVICE_DUE | WARRANTY_END | RECOMMENDED_NEXT
ReminderStatus      ACTIVE | SENT | COMPLETED | CANCELLED
NotificationChannel EMAIL | IN_APP | PUSH | WHATSAPP
NotificationType    SERVICE_REMINDER | MONTHLY_REMINDER | INVOICE | OFFER | INVITE | CAR_READY | WARRANTY_END | PAYMENT_REMINDER | ANNOUNCEMENT | MESSAGE
NotificationStatus  QUEUED | SENT | DELIVERED | FAILED | SKIPPED
SuggestionField     OIL_BRAND | OIL_GRADE | FILTER_BRAND | BATTERY_BRAND | TIRE_BRAND | BRAKE_PAD_BRAND | SERVICE_NAME | VEHICLE_MAKE | VEHICLE_MODEL
OfferTarget         ALL | OVERDUE | INACTIVE_6M
ApplicationStatus   NEW | APPROVED | REJECTED
```

Enum values are mirrored in `packages/contracts` so the API, web and mobile apps share them.

---

## 6. Tenant isolation design (Postgres RLS)

### 6.1 Database roles

| Role | Used by | Rights |
|---|---|---|
| `gearva_migrator` | `prisma migrate` only | Owns the schema, runs DDL |
| `gearva_app` | The API at runtime (`DATABASE_URL`) | `NOSUPERUSER NOBYPASSRLS`. CRUD on tables, except **INSERT + SELECT only** on `audit_logs` and `payments` (no UPDATE or DELETE), **no DELETE** on tables whose rows are never deleted (`garage_customers`, `vehicles`, `visits`, `service_records`, `reminders`, `service_types`, `invoices`, `invoice_counters`, `offers`; soft delete or a status instead), and **SELECT only** on `owners` (section 6.6) |
| `gearva_platform` | Admin module and auth credential lookups (`PLATFORM_DATABASE_URL`) | `BYPASSRLS`. Used only for: admin usage counts, login lookups, daily jobs that iterate garages. Any use that reads garage records must write an `admin_access_logs` row |

**Creating the roles.** Roles are cluster-level and need a superuser (or `CREATEROLE`), which `gearva_migrator` must not have, so they are **not** created in a Prisma migration. Instead:
- A one-time bootstrap script `packages/database/sql/bootstrap-roles.sql` creates the three roles (passwords from env) and makes `gearva_migrator` the owner of the database's `public` schema. Locally, Docker Compose runs it on first start of an empty Postgres volume. On Render (no shell on the free plan) the same is done from your computer by `npm run bootstrap:render -w @gearva/database -- "<External Database URL>"`, which also gives the roles random passwords and prints the API's three connection URLs.
- Every Prisma migration (run as `gearva_migrator`) grants rights on **the tables it creates**, by name: `SELECT, INSERT, UPDATE, DELETE` to `gearva_app` and `gearva_platform` (platform tables from section 2 go to `gearva_platform` only, unless the table's section says the API needs them under tenant context), or `SELECT, INSERT` only for append-only tables (`audit_logs`, `payments`). There are no default privileges, so a new table has no access until its migration grants it, and neither runtime role has any right on `_prisma_migrations`. Keep the passwords in env variables.

**Managed Postgres (Render), in place since the deploy step (2026-11-11):** managed databases usually do not let you grant `BYPASSRLS`, so `gearva_platform` must not depend on it. Every table with RLS has an explicit policy for that role (migration `platform_access_policies`; `tenantPolicySql` adds it for new tenant tables):

```sql
CREATE POLICY platform_access ON vehicles TO gearva_platform USING (true) WITH CHECK (true);
```

The isolation guarantees stay the same, because a policy applies only to the roles it names, and `gearva_app` still only matches its own `garage_id`. `owners` has RLS enabled too (section 6.6), so it has the same `platform_access` policy. Table grants still limit what `gearva_platform` may do (payments and access logs stay append-only). `bootstrap:render` asks for `BYPASSRLS` and creates the role without it if refused; the test suite passes both ways, and `rls.test.ts` fails if a table with RLS lacks the policy. Creating roles needs `CREATEROLE`; if a host only gives one database user, the script says so and changes nothing.

### 6.2 Policy pattern

Applied to **every** table that has `garage_id`:

```sql
ALTER TABLE vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON vehicles
  USING      (garage_id = NULLIF(current_setting('app.garage_id', true), '')::uuid)
  WITH CHECK (garage_id = NULLIF(current_setting('app.garage_id', true), '')::uuid);
```

If `app.garage_id` is not set, the policy matches nothing, so a forgotten context returns zero rows instead of leaking data. For `garages`, the condition is `id = ...`.

### 6.3 Setting the context from Prisma

Every request runs its queries in a transaction that starts with:

```sql
SELECT set_config('app.garage_id', $1, true);   -- true = local to this transaction
```

This is implemented once as `runAsTenant(client, garageId, fn)` in `packages/database/src/tenant.ts`: an interactive `$transaction` that runs `set_config` first and then `fn(tx)`. The API uses it only through `TenantDb.run(fn)` (`apps/api/src/common/db`), which takes the garage from the request context. Application code never calls `set_config` directly and never gets the raw `gearva_app` client.

Why not a `$allOperations` client extension: it wraps each query in its own batch transaction, so it cannot hold a row lock across several queries. Invoice numbering and payments (flow.md sections 7.1 and 8.1) need exactly that, so one explicit transaction per unit of work is used instead.

### 6.4 Owner (mobile) access

The owner app reads across garages by `ownerId`. In phase 6, add a second read policy on the owner-facing tables (`vehicles`, `visits`, `service_records`, `invoices`, `reminders`, `notifications`):

```sql
CREATE POLICY owner_read ON invoices FOR SELECT
  USING (owner_id = NULLIF(current_setting('app.owner_id', true), '')::uuid);
```

`invoice_items` and `payments` get the same through `EXISTS` on their invoice. The `ownerId` columns already exist from phase 2, so this needs no data migration. Owner policies are `SELECT` only.

Built in step 6.2 (migration `owner_context`): `runAsOwner(client, ownerId, fn)` in `packages/database/src/tenant.ts` (the API's `OwnerDb`) sets `app.owner_id` and never `app.garage_id`, so every `tenant_isolation` policy matches nothing. All owner policies are `TO gearva_app`:
- `owners`: `owner_self_read` (the owner's own row; changes to it go through the platform role).
- `garage_customers`: `owner_read`, and `owner_preferences` (`FOR UPDATE`, own live rows). A trigger, `garage_customers_owner_update_guard`, refuses any change other than `remindersOptOut` and `marketingOptOut` when the owner context is set.
- `garages` and `garage_settings`: `owner_read` for garages (not deleted) where the owner is a live customer.

Step 6.3 (migration `owner_read`) added `owner_read` on `vehicles`, `visits`, `service_records`, `reminders` and `invoices` (by `owner_id`), `invoice_items` and `payments` (through their invoice), `branches` and the garage's own `service_types` (garages where the person is a live customer; global types are readable already), and `files`: only the PDFs of the person's invoices and the logos of their garages. Step 6.4 (migration `owner_inbox_push`) added `owner_inbox_read` and `owner_inbox_mark_read` on `notifications`: the owner's own `IN_APP` rows only, and a trigger, `notifications_owner_update_guard`, lets an owner change nothing but `readAt`.

Step 6.5 (migration `offers_owner_app`) added `owner_read` on `offers` and `owner_offer_images` on `files`, for garages where the person is a live customer who has not turned offers off, and the `offer_views` owner policies above. Step 7.27 (migration `offer_branch`) added `owner_read` on `customer_branches` (the person's own rows) and limits both offer policies to the person's branches when the offer has one.

### 6.5 Guard rails
- A test queries `pg_tables`/`pg_policies` and **fails if any table with a `garage_id` column has no RLS policy**.
- The tenancy suite (`npm run test:tenancy`) runs through the HTTP API with two garages.
- Migrations that add a tenant table must add its policy in the same migration. Keep the list of tenant tables in one place (`packages/database/src/tenant-tables.ts`) and generate the policy SQL from it (`npm run rls:sql -w @gearva/database -- <table>`).

### 6.6 Owners from garage code, and garage-scoped foreign keys

Decided in step 2.1 (2026-10-23); the earlier text called `owners` a platform table that only admin and auth code reach, but adding a customer (flow.md 3.1) is garage code.

**Owners: linked-only access.** `owners` has no `garage_id`, yet garage code needs a customer's phone, name, email and locale. So:
- `owners` has RLS enabled (not forced) with one policy, `owners_linked_read`: `gearva_app` may `SELECT` an owner only when a `garage_customers` row of the current garage points to it. A garage can never list or search all owners, even with a buggy query.
- `gearva_app` has no `INSERT`/`UPDATE` on `owners`. It gets an owner's id with `SELECT find_or_create_owner(phone, email, name, locale)`: a `SECURITY DEFINER` function that needs a tenant context and a phone (E.164) or an email (lower case). It finds the person by phone, else by login email, else creates them, and returns **only the id**, so the table cannot be browsed. A phone joins a person known only by email; a login email is set only for someone with neither one nor a password.
- A garage completes its own customers with `SELECT set_owner_contact(ownerId, phone, email, oldEmail)` (step 7.23), another `SECURITY DEFINER` function. It needs a tenant context and an owner linked to a live customer of that garage. It sets a phone only for someone without one (`PHONE_USED` otherwise), and the login email only while there is no password, when nobody else uses it, and only over nothing or the email this garage had itself.
- `gearva_platform` (admin, owner login in Phase 6) reads and writes `owners` normally.
- Rows created in SQL get UUID v7 ids from `gearva_uuid_v7()` (Postgres 18 has `uuidv7()` built in).

**Garage-scoped foreign keys.** Every link between two tenant tables includes the garage: for example `vehicles(garage_id, garage_customer_id)` references `garage_customers(garage_id, id)`, which is unique. Postgres checks foreign keys without RLS, so a plain `garage_customer_id` FK would accept a car of garage A pointing to a customer of garage B if code ever passed the wrong id. With the garage in the key, the database refuses it. Used for links to `branches`, `users`, `garage_customers`, `vehicles`, `visits` and `service_records`. Links to `owners` and `service_types` stay single-column (owners are global; service types may be global rows).

---

## 7. Indexes and constraints (minimum set)

```
garages            (status, expiresAt)
users              U(email); U(phone); U(inviteTokenHash); (garageId, role); U(garageId) WHERE role = 'OWNER' (exactly one owner)
branches           U(garageId, code)
garage_customers   U(garageId, ownerId); (garageId, deletedAt)
customer_branches  PK(garageCustomerId, branchId); (branchId); U(garageCustomerId) WHERE isHome
vehicle_branches   PK(vehicleId, branchId); (branchId); U(vehicleId) WHERE isHome
owners             U(phone); U(email); U(inviteTokenHash)
vehicles           U(garageId, plateNormalized) WHERE deletedAt IS NULL; (garageId, garageCustomerId); (ownerId)
visits             (garageId, branchId, openedAt DESC); (vehicleId, openedAt DESC)
service_records    (vehicleId, serviceTypeId, performedAt DESC); (garageId, performedAt DESC); (visitId)
suggestions        U(garageId, field, valueNormalized) (also serves prefix search, see 4.4)
service_types      U(code) WHERE garageId IS NULL; U(garageId, code) WHERE garageId IS NOT NULL
branches, users, garage_customers, vehicles, visits, service_records, invoices, offers, files
                   U(garageId, id): targets of the garage-scoped foreign keys (section 6.6)
reminders          (garageId, status, nextDueDate); (vehicleId, serviceTypeId, status)
invoices           U(garageId, number); U(branchId, year, seq); U(visitId) WHERE status <> 'CANCELLED'; (garageId, status); (garageCustomerId); (garageId, issuedAt DESC)
invoice_items      (invoiceId)
payments           (invoiceId); (garageId, paidAt)
notifications      U(garageId, dedupeKey); (garageId, status, scheduledFor); (garageId, branchId, createdAt DESC); (ownerId, readAt)
audit_logs         (garageId, createdAt DESC); (entityType, entityId)
sessions           U(refreshTokenHash); (subjectType, subjectId)
```

CHECK constraints:
- `payments.amountCents > 0`
- `invoices.paidCents >= 0 AND invoices.paidCents <= invoices.totalCents`
- `invoices.remainingCents = invoices.totalCents - invoices.paidCents`
- `invoices.totalCents = subtotalCents - discountCents + vatCents`; `invoices` money columns `>= 0`; `discountCents <= subtotalCents`; a percent discount is 0 to 100
- `invoice_items.quantity > 0`, money columns `>= 0`; `offers.discountValue >= 0`; `files.sizeBytes >= 0`
- `vehicles.currentKm >= 0`, `service_records.odometerKm >= 0`
- `vehicles.avgDailyKm >= 0`, `visits.odometerKm >= 0`; `service_records.quantity > 0`; money columns of `service_records` `>= 0`; `service_types` intervals `> 0` when set (step 2.1)
- `invoices.status = 'CANCELLED'` requires `cancelReason IS NOT NULL`

---

## 8. Derived values (not stored, or cached)

| Value | How |
|---|---|
| Estimated current km | `currentKm + avgDailyKm x days since lastOdometerAt` (flow.md section 5) |
| Service history timeline | `service_records` for a vehicle ordered by `performedAt DESC` |
| Debt list | invoices with status `UNPAID` or `PARTIALLY_PAID`, grouped by customer |
| Customer value | `SUM(invoices.totalCents)` where status is not `CANCELLED`, per customer |
| Revenue per day / month / year / service / branch | aggregates over `payments` (cash received) or `invoices` (invoiced). Decide which one the screen shows and label it clearly |
| Offer redemptions | `COUNT(invoices WHERE offerId = X AND status <> 'CANCELLED')` |
| Garage usage (admin) | counts of customers, vehicles, invoices, notifications per garage via `gearva_platform` |
| Branch count | `COUNT(branches WHERE isActive)` |

---

## 9. Seed data (`npm run db:seed`)

1. One `SUPER_ADMIN` (email and password from env; 2FA is optional and can be turned on from the Account page). Added in Phase 1 step 1.4.
2. Global `service_types` with the starting values from section 4.4 (confirmed 2026-10-23). Added in step 2.1.
3. `system_settings`: no rows are seeded. The defaults live in `packages/contracts/src/system-settings.ts`, and a row exists only once an admin changed a value (step 5.3), so the seed and the code can never disagree.
4. Development only: a demo garage with owner login, two branches, a few customers, vehicles and visits. Added in step 1.6: "Demo Garage" (ACTIVE, paid for a year, branches BR1 and BR2) with an OWNER whose login is `SEED_DEMO_OWNER_EMAIL` / `SEED_DEMO_OWNER_PASSWORD`; skipped in production or when those are empty. Customers, vehicles and visits are added in Phase 2.

The seed is `packages/database/src/seed.ts`, compiled with the package. It only creates missing rows and never changes existing ones.

---

## 10. Migration workflow

- Change `schema.prisma`, then from `packages/database` run `npx prisma migrate dev --create-only --name <what_changed>`, add the hand-written SQL (grants, RLS, partial indexes, CHECKs) to the generated file, then `npx prisma migrate dev` to apply it. Run Prisma directly like this rather than `npm run db:migrate -- --name ...`: Windows PowerShell drops the `--`, so the flags never reach Prisma.
- Prisma cannot express RLS policies, partial unique indexes or CHECK constraints. Add them as raw SQL in the same migration folder.
- Never edit a migration that has already been applied anywhere. Create a new one.
- Forward references (section 1): when a migration creates a table that an earlier table already points to, the same migration adds the missing FK. Known cases: `notifications.ownerId` → `owners` (added in Phase 2, step 2.1), `garage_settings.logoFileId` → `files` (added in Phase 3, step 3.1).
- Production: `prisma migrate deploy` runs as a separate deploy step using `MIGRATION_DATABASE_URL`.
