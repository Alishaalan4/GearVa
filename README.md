# Gearva — Keep you moving

Gearva is a multi-tenant SaaS for car garages. Garages record services and invoices; the system calculates the next service, reminds customers, and gives the platform owner a control panel for subscriptions.

This repository is the single monorepo for everything. **Read this file first, then `flow.md` (how the system behaves) and `database.md` (the data model).** Together they are the source of truth. If code and docs disagree, fix one of them in the same commit.

---

## 1. The three products

| # | Product | Users | Where | Purpose |
|---|---|---|---|---|
| V1 | **Garage System** (`garage-web`) | Garage owner, manager, mechanic, receptionist | Responsive web (phone + laptop), Arabic/English, RTL | Customers, vehicles, quick service entry, invoices, payments, reminders, offers |
| V2 | **Admin System** (`admin`) | The platform owner (super-admin) + optional admins | Web, separate domain, optional 2FA, Arabic/English | Create garage accounts, subscriptions, usage monitoring, system settings |
| V3 | **Owner App** (`gearva-mobile`, its own repository) | Car owners (garage customers) | Flutter (Android and iOS), built by an outside developer (decision 2026-11-15) | See cars, service history, invoices, offers, notifications. Login by email + password, set through an invite link from the garage (decisions 2026-10-29, 2026-11-15). The API it uses is specified in `docs/mobile-api.md` |

One backend (`api`) serves all three.

**Core promise:** a garage only ever sees its own customers. Tenant isolation is the most important rule in the whole system.

---

## 2. Tech stack

TypeScript everywhere. Use the current stable major version of each tool, and check its docs before installing, **except where this table pins a major version**. A pin is there because something else in the stack does not support the newer major yet; re-check the reason before upgrading.

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Node.js LTS (22 or 24) | |
| Language | **TypeScript 5.9** (pinned) | TS 6/7 not yet supported by `typescript-eslint` and the Nest 11 CLI |
| Package manager | **npm** (workspaces) | Commit `package-lock.json`. Use `npm ci` in CI and Docker |
| Monorepo tooling | **Turborepo** | Task caching and ordering |
| Backend | **NestJS 11** (pinned) | Modular, guards, interceptors. Nest 12 is ESM-only and `nestjs-zod` supports only Nest 10/11 |
| Validation | **Zod** (schemas live in `packages/contracts`), via `nestjs-zod` | One schema validates API input and web forms |
| Database | **PostgreSQL 16+** | Row-Level Security for tenant isolation |
| ORM | **Prisma 7** | Prisma 7 needs `prisma.config.ts` and a driver adapter (`@prisma/adapter-pg`). Follow the Prisma docs |
| Queues / cache | **Redis + BullMQ** | Daily reminders, notification sending, PDF generation, rate limiting |
| Web apps | **Next.js 16** (App Router) + **Tailwind CSS** | |
| Web UI kit | shadcn/ui, TanStack Query, TanStack Table, react-hook-form | |
| i18n | `next-intl`, Arabic + English, RTL | Use Tailwind logical utilities (`ms-`, `me-`, `ps-`, `pe-`, `text-start`) and never `ml-`/`mr-` |
| Mobile | **Flutter** | Decided 2026-11-15 (was Expo): built by an outside Flutter developer in its own repository, `gearva-mobile`, against `docs/mobile-api.md`. Push through Firebase Cloud Messaging |
| PDF | **Puppeteer** (HTML to PDF) in a BullMQ worker | Handles Arabic RTL well |
| Email | Behind a channel adapter (Resend, Amazon SES or Brevo) | |
| Files | S3-compatible storage (Cloudflare R2 in production, local disk in dev) | |
| Auth | JWT access + refresh tokens in httpOnly cookies (web), optional TOTP 2FA for admins | |
| Tests | Jest + Supertest (api), Vitest (packages), Playwright (e2e, later) | |
| Lint / format | **ESLint 9** (pinned) + Prettier, shared from `packages/config` | Flat config. `eslint-config-next` plugins (react, import, jsx-a11y) do not support ESLint 10 yet |
| Local infra | Docker Compose (Postgres + Redis only) | Apps run with `npm run dev`, not in Docker |
| Production | **Render** (api, garage-web, admin, managed Postgres, Key-Value/Redis), Cloudflare for DNS | See "Deployment" |

---

## 3. Repository structure

```
gearva/
├── apps/
│   ├── api/                      # NestJS backend (one API for V1, V2 and mobile)
│   │   ├── src/
│   │   │   ├── main.ts
│   │   │   ├── worker.ts         # BullMQ workers entrypoint (can start inside main.ts at first)
│   │   │   ├── common/           # tenant context, guards, interceptors, filters, pagination
│   │   │   ├── auth/             # login, refresh, invites, password reset, 2FA
│   │   │   ├── admin/            # ALL V2 endpoints (own guard, own route prefix)
│   │   │   ├── garages/
│   │   │   ├── branches/
│   │   │   ├── users/            # garage staff
│   │   │   ├── owners/           # global car-owner accounts
│   │   │   ├── customers/        # per-garage link to an owner
│   │   │   ├── vehicles/
│   │   │   ├── visits/           # one visit = one invoice
│   │   │   ├── maintenance/      # service records, next-change logic
│   │   │   ├── suggestions/      # per-garage autocomplete (brands, grades, makes)
│   │   │   ├── invoices/
│   │   │   ├── payments/
│   │   │   ├── subscriptions/
│   │   │   ├── reminders/
│   │   │   ├── notifications/    # channel interface + adapters
│   │   │   ├── offers/
│   │   │   ├── files/
│   │   │   ├── audit/
│   │   │   └── health/
│   │   └── package.json
│   ├── garage-web/               # Next.js, V1
│   │   ├── app/                  # routes under app/[locale]/...
│   │   ├── components/           # app-specific components
│   │   ├── features/             # customers/, vehicles/, quick-entry/, invoices/ ...
│   │   ├── lib/                  # api client, auth, utils
│   │   └── messages/             # ar.json, en.json
│   ├── admin/                    # Next.js, V2 (separate deployment and domain)
├── packages/
│   ├── database/                 # Prisma schema, migrations, seed, RLS SQL, client factory
│   ├── contracts/                # Zod schemas, DTO types, enums, constants, km/miles helpers
│   ├── ui/                       # small Tailwind components shared by garage-web and admin
│   └── config/                   # shared tsconfig, eslint, prettier
├── docs/                         # flow.md, database.md, mobile-api.md (owner app contract), mobile-brief.md
├── .github/workflows/ci.yml      # CI: lint, typecheck, test, test:tenancy (section 8)
├── docker-compose.yml            # Postgres + Redis for local development
├── render.yaml                   # Render Blueprint: every production service (section 9)
├── turbo.json
├── package.json                  # npm workspaces
├── .env.example
├── CLAUDE.md                     # working rules for AI assistants
└── README.md
```

Do **not** create `packages/utils` until real duplication exists. `packages/ui` was created in step 1.6b, when `garage-web` needed the same form controls as `admin`. It ships TypeScript source (each app lists it in `transpilePackages` and scans it with Tailwind `@source`) and holds only pieces with no app-specific imports: anything that uses an app's translations or API client stays in that app. Business workflows never go in shared packages.

### Naming rules

- Nest "service" means a provider class. The domain concept "service" is called **maintenance** in code (`maintenance/`, `ServiceRecord`, `ServiceType`).
- Route prefixes: garage staff `/v1/...`, admin `/admin/v1/...`, owner mobile `/mobile/v1/...`.
- Files: `kebab-case.ts`. Classes: `PascalCase`. DB tables: `snake_case` (via `@@map`). Columns in Prisma are `camelCase` mapped to `snake_case`.

---

## 4. Getting started (local)

```bash
# 1. Install
npm install

# 2. Environment
cp .env.example .env

# 3. Start Postgres + Redis
npm run db:up

# 4. Database
(cd packages/database && npx prisma migrate deploy)   # apply all migrations (incl. RLS SQL); rerun after any DB wipe
npm run db:seed           # the first super-admin (more seed data arrives with later steps)

# 5. Run everything
npm run dev               # turbo runs api + garage-web + admin
```

Default local ports: `api` 4000, `garage-web` 3000, `admin` 3001, Postgres 5432, Redis 6379.

### Root `package.json` scripts

```
dev, build, lint, typecheck, test, format, format:check
db:up, db:down, db:generate, db:migrate, db:reset, db:seed, db:studio
test:tenancy          # the tenant-isolation suite, must always pass
```

`db:seed` and `test:tenancy` are added in Phase 1, when there is something to seed and test.

`npm run demo:cars -w @gearva/database -- <garage staff email>` adds six sample cars (one of each status: Overdue, Due soon, OK, No reminder) to that garage, to try the Customers page and reminders (step 7.12, flow.md 3.3); add `--remove` to take them away.

`npm run owner:email -w @gearva/database -- <current email> <new email>` shows what changing an owner app login email would do; add `--yes` to change it (step 7.16, flow.md 11.8). For the live database, set `PLATFORM_DATABASE_URL` in the shell to the value from gearva-api's Environment on Render first.

`npm run backup -w @gearva/database` copies the live database to `Desktop/Gearva-backups` and checks the copy; `npm run restore -w @gearva/database -- <file.dump>` puts one into a new, empty database (step 7.20, docs/deploy.md "Backup and restore").

`db:reset` (local only) empties the development database, applies every migration and seeds it. It is a script of its own, not `prisma migrate reset`, which needs rights the migrator role does not have and loses the app roles' schema grant. It needs the migrator to have CREATE on the database: new Docker volumes get it from `docker-init.sh`; an older volume needs it once (the script prints the command).

### Environment variables (`.env.example`)

```
NODE_ENV=development

# Database (three roles, see database.md section 6)
DATABASE_URL=postgresql://gearva_app:gearva_app@localhost:5432/gearva          # runtime, RLS enforced
MIGRATION_DATABASE_URL=postgresql://gearva_migrator:gearva_migrator@localhost:5432/gearva
PLATFORM_DATABASE_URL=postgresql://gearva_platform:gearva_platform@localhost:5432/gearva  # admin stats only

REDIS_URL=redis://localhost:6379

# Auth
JWT_ACCESS_SECRET=change-me                          # signs access tokens; 32+ chars in production
APP_URL_GARAGE=http://localhost:3000
APP_URL_ADMIN=http://localhost:3001
API_URL=http://localhost:4000                        # where the web apps forward /v1 and /admin/v1
TOTP_ENCRYPTION_KEY=                                 # 32 random bytes, base64; encrypts admin TOTP secrets (AES-256-GCM)

# Seed (npm run db:seed): the first SUPER_ADMIN (password: 12+ characters)
SEED_ADMIN_EMAIL=admin@gearva.online
SEED_ADMIN_PASSWORD=
SEED_DEMO_OWNER_EMAIL=owner@demo.gearva.local       # development only: demo garage owner login
SEED_DEMO_OWNER_PASSWORD=                            # 10+ characters; empty = no demo garage

# Email (adapter: console | resend)
EMAIL_ADAPTER=console
EMAIL_FROM="Gearva <no-reply@gearva.online>"
RESEND_API_KEY=                                      # required with EMAIL_ADAPTER=resend

# Files (adapter: local | s3); s3 = Cloudflare R2 in production, all four required
FILES_ADAPTER=local
S3_ENDPOINT=                                         # https://<account id>.r2.cloudflarestorage.com
S3_BUCKET=
S3_ACCESS_KEY=
S3_SECRET_KEY=

# Shared by the API and both web apps (32+ characters, required in production): the web
# apps pass the visitor's IP on to the API with it (section 9). Empty locally.
PROXY_SECRET=

# Push to the owner app (step 6.4): the whole Firebase service account key file as one
# value (Firebase > Project settings > Service accounts > Generate new private key).
# Empty = no push; the in-app inbox still works. A secret: never commit it.
FCM_SERVICE_ACCOUNT_JSON=

# Later
WHATSAPP_ADAPTER=disabled
```

---

## 5. Architecture rules (the important part)

Anyone writing code here (human or AI) must follow these.

### 5.1 Tenant isolation
1. Every tenant table has a `garage_id` column. See `database.md` for the list.
2. Every request resolves a **tenant context** (`garageId`, `userId`, `role`, `branchId?`) in `common/`, stored with `AsyncLocalStorage` (nestjs-cls).
3. The Prisma client used at runtime is wrapped so every query runs in a transaction that first executes `SELECT set_config('app.garage_id', '<id>', true)`. Postgres RLS policies then filter by it. This is the **second** line of defense.
4. The **first** line is code: services always filter by `garageId` from context, never from the request body or URL.
5. Never accept `garageId` from the client for garage endpoints.
6. The suite `npm run test:tenancy` creates two garages and proves garage A can never read, update or delete garage B data through every endpoint. **Add the new endpoint to this suite in the same commit as the endpoint** (`apps/api/test/tenancy.spec.ts`; the suite fails when a `/v1` route has no case).

### 5.2 Auth and roles
- Garage staff roles: `OWNER`, `MANAGER`, `MECHANIC`, `RECEPTIONIST`. Permission matrix in `flow.md`.
- Admin roles: `SUPER_ADMIN`, `ADMIN`. Admin TOTP 2FA is optional per admin and recommended (flow.md 2.3). Admin endpoints live only under `apps/api/src/admin` with `AdminGuard`.
- Owners (mobile) log in with an email and password given by their garage (decision 2026-10-29, replacing phone + one-time code; designed in Phase 6, see flow.md 2.4).
- Access tokens are JWTs that last 15 minutes. Refresh tokens are random values that last 30 days; only their hash is stored in `sessions`. Every refresh replaces the token, and presenting an already-replaced one revokes all of that person's sessions (it means the token was copied).
- Both live in httpOnly, SameSite=Lax cookies (Secure in production) that are **host-only**: each web app forwards its API paths to the API (`admin` forwards `/admin/v1/*`, `garage-web` forwards `/v1/*`), so the browser sees the cookies as belonging to `admin.gearva.online` or `gearva.online` and never sends admin cookies to the garage app or the other way round. No CORS and no shared cookie domain are needed.

### 5.3 Subscription lock
A global guard rejects every garage request when the garage is `SUSPENDED` or `expiresAt < now`, with error code `GARAGE_LOCKED`. The web app shows a lock screen. No manual work is needed after the date passes.

### 5.4 Data rules
- IDs are UUID v7 (`@default(uuid(7))`).
- Timestamps are stored in UTC. Each garage has a timezone (default `Asia/Beirut`).
- **Money is stored as integer cents** (`Int`), currency USD. LBP is a display-only conversion using a garage-set rate. Never use floats for money.
- **Distance is stored in km internally.** Each vehicle has a display unit (`KM` or `MI`). Convert only at the edges using helpers in `contracts` (1 mi = 1.609344 km).
- Invoices are **never deleted**. A mistake is fixed by cancelling with a reason and issuing a new invoice.
- Invoice numbers are sequential per garage + branch + year with no gaps, allocated in a transaction (see `flow.md`).
- Customer lists can never be exported. All list endpoints are paginated (max 50 per page) and rate limited. There is no CSV export endpoint.

### 5.5 Notifications
All outgoing messages go through one interface:

```ts
interface NotificationChannel {
  channel: 'EMAIL' | 'IN_APP' | 'PUSH' | 'WHATSAPP';
  send(input: { recipient: string; template: string; locale: 'ar' | 'en'; data: Record<string, unknown> }): Promise<SendResult>;
}
```

Build `EMAIL` first (Phase 1); `IN_APP` comes with the owner app in Phase 6 (decision 2026-11-05; built in step 6.4: the inbox row, with a push to the owner's phones through Firebase, flow.md 9.6, so `PUSH` is not a separate channel). `WHATSAPP` is a later adapter and must need zero changes outside `notifications/`. Every send writes a `notifications` row (status, channel, error; log and in-app inbox are one table, see database.md 4.6) and uses a dedupe key. `SendResult` is `{ ok: true } | { ok: false, error, retryable? }`; the pipeline stores `SENT`, `FAILED` or `SKIPPED` from it. A failure marked `retryable` (provider down, rate limited), or an adapter that throws, is tried again with backoff, 3 attempts in all (flow.md 9.4); any other failure is final at once.

### 5.6 API conventions
- REST + JSON, validated with Zod schemas from `packages/contracts`.
- Error shape: `{ "code": "INVOICE_ALREADY_CANCELLED", "message": "...", "details": {} }`. Codes are constants in `contracts`.
- Pagination: `?page=1&pageSize=20`, response `{ items, page, pageSize, total }`.
- Every mutating endpoint writes an `AuditLog` row (interceptor).
- Heavy work (PDF, emails, reminders) goes to BullMQ, never inline in a request.

### 5.7 Frontend conventions
- Server state with TanStack Query. Forms with react-hook-form + Zod resolver using the **same** schema as the API.
- Mobile-first layouts: mechanics use phones in the garage.
- The visual design (colours, font, layouts, dark mode) comes from the user's prototype `docs/design/gearva-demo.html` (decision 2026-10-29): it restyles garage-web and admin; logic, API and data stay as built. Screens are built plain first and restyled in the design step after Phase 2. The colours and dark mode live in `packages/ui/src/theme.css` as named tokens (`bg-page`, `text-muted`, `bg-brand`...): use these, not Tailwind's palette colours such as `slate-500`. Plus Jakarta Sans has no Arabic letters, so Arabic text uses IBM Plex Sans Arabic.
- **Quick entry must stay under 20 seconds**: search by plate or phone, tap a service, confirm. Do not add required fields to this flow. Extra fields go in the collapsed "More details".
- Every user-facing string goes through `next-intl` (`messages/ar.json`, `messages/en.json`). No hardcoded text.

---

## 6. Build roadmap (work step by step)

Each phase ends with a working, tested slice. Do not start the next phase until the "Done when" list is true. After phase 5, deploy a first version (see "Deployment").

### Phase 0: Skeleton
- npm workspaces, Turborepo, `packages/config`, `packages/contracts`, `packages/database`, `apps/api`, `apps/garage-web`, `apps/admin`
- Docker Compose for Postgres + Redis, `.env.example`, scripts above
- **Done when:** `npm run dev` starts all apps, `GET /health` works, lint and typecheck pass.

### Phase 1: Auth, tenancy, garages
- Prisma schema for: `AdminUser`, `Garage`, `GarageSettings`, `Branch`, `User`, sessions, `AuditLog`, `Notification`
- Minimal notification module: the channel interface and the email adapter (console output in dev), because the garage owner's invite email is needed now. Later phases only enqueue notifications
- Audit interceptor, so every mutating endpoint writes an `AuditLog` row from day one
- Two DB roles, RLS policies, tenant context, Prisma wrapper
- Admin login (optional 2FA); admin creates a garage, generates the owner login (invite email), suspends, resets password
- Staff login, staff roles, branches
- Subscription lock guard
- **Done when:** admin creates a garage, owner logs in, and `test:tenancy` proves isolation. A suspended garage is locked.

### Phase 2: Customers, vehicles, maintenance
- `Owner`, `GarageCustomer`, `Vehicle`, `ServiceType`, `Suggestion`, `Visit`, `ServiceRecord`
- Quick entry screen (under 20 seconds), service history timeline, km/miles, average daily usage and estimated km
- Next-change logic and reminder rows created on save
- **Done when:** a mechanic can add a customer, a car, and a service on a phone in under 20 seconds, and the next due km/date is correct.

### Phase 3: Invoices and payments
- `Invoice`, `InvoiceItem`, `InvoiceCounter`, `Payment`, `File` (logo, invoice PDFs), "Finish visit" creates the invoice
- Create the `Offer` table in this phase's migration too, so `invoices.offerId` has a real foreign key. A typed discount can be applied on an invoice; picking an offer comes with the offer screens, targeting and broadcasts in Phase 7
- PDF generation (Arabic + English), print, cancel with reason, edit window, debt list, garage invoice settings
- A simple income summary for owners and managers: today and this month, money received vs invoiced (decision 2026-11-02, flow.md 8.3). The full revenue screens stay in Phase 7
- **Done when:** finishing a visit produces a correct sequential invoice PDF, partial payments update the remaining amount, and the debt list is right.
- The first deployment was planned here and moved to after Phase 5 (decision 2026-11-05): with only test users, it waits until the admin side is complete.

### Phase 4: Reminders and notifications
- Extend the notification module from Phase 1: notification log screen (the `notifications` table), retries, dedupe keys, the reminder scan BullMQ job, monthly reminder (off by default), daytime-only rule, fair-use cap
- An optional customer email, and a "Reminders due" list where staff send each reminder on WhatsApp in one tap (decisions 2026-11-05, flow.md 9: until the owner app and an automatic WhatsApp channel exist, email is the only automatic channel). The in-app adapter and inbox move to Phase 6, with the owner app that reads them
- **Done when:** the reminder scan reaches each due car exactly once per round (an email, or a place on the WhatsApp list) and the log shows sent or failed.

### Phase 5: Admin completion
- Subscription payments, expiring-soon list, paid/unpaid list, usage monitoring, system settings (default service types, reminder rules), view-as-garage with access log, business view
- Public website with an application form, and an admin **Applications** page: approving an application creates the garage and sends the owner's invite link (decision 2026-10-29, from the design prototype). The website is public pages inside `garage-web`, not a separate app (decision 2026-11-09: no extra service to host; it can move out later). See flow.md 11.6
- Monitoring shows simple counts per garage (messages sent and failed, last login, customers, cars, invoices), with no cost estimate while no paid channel exists (decision 2026-11-09)
- Added after the phase (2026-11-16): branches are added and switched off and on by the admins only (flow.md 11.7), and the super admin's **Users** page for every admin, garage staff member and app user, with reset links and typed passwords (flow.md 11.8). Step 5.10: **Messages** to garages (a banner in garage-web and an optional email to each owner, flow.md 11.9), the **Audit log** page (flow.md 11.10), "sign out everywhere" on the Users page, and branch changes for super admins only.
- **Done when:** the admin can run the whole subscription lifecycle without touching the database.
- **Deploy a first version to Render now (section 9),** on free instances while only test users use it.

### Phase 6: Owner mobile app
The app is **Flutter**, built by an outside developer in its own repository (`gearva-mobile`); this repository builds the API it uses, `/mobile/v1`, specified in `docs/mobile-api.md` (decision 2026-11-15). The developer starts from `docs/mobile-brief.md` and the contract, against their examples, while the API is built step by step:
- **6.0** The contract (`docs/mobile-api.md`) and the brief for the developer; docs changed for Flutter and the owner login decisions.
- **6.1** Owner accounts: login columns on `owners` (`owner_otps` dropped), "Invite to the app" in the garage app (removed in step 7.23: owners create their password in the app), the set-password page for owners on `gearva.online`, and the privacy policy page (`/privacy`, needed by the app stores).
- **6.2** Owner auth API: login, refresh (Bearer tokens, not cookies), logout, forgot password, profile, preferences per garage, change password, delete account.
- **6.3** Owner read API with the `owner_read` policies (database.md 6.4): cars, next services, history, invoices and their PDFs, garage logos.
- **6.4** In-app notifications (the `IN_APP` adapter and inbox, moved here from Phase 4), push through Firebase Cloud Messaging, device tokens.
- **6.5** Offers: creating and editing offers in the garage app (moved here from Phase 7, decision 2026-11-15), and the offers in the owner app.
- **Done when** (decision 2026-11-15: this project delivers the API and the documents; the Flutter app is the developer's own work and schedule): every endpoint in `docs/mobile-api.md` is live on the server and covered by tests, including an owner of two garages who sees both and a tenancy suite proving an owner reaches nothing that is not theirs; a push reaches a test device token through Firebase; and the final contract PDF, with a test owner login, is handed over.

### Phase 7: Offers, revenue screens, polish
- **After delivery (user requests 2026-11-21), one step at a time, each checked locally before it is pushed (a push goes live):** 7.1 email to the admin for each new garage application; 7.2 invoice settings inside the Invoices page; 7.3 reminders and the message log on one page; 7.4 reminder settings per garage move to the admin; 7.5 one Revenue page with income and debts.
- Offer targeting and the redemption report (creating offers and showing them in the owner app moved to step 6.5; sending one to the customers is step 7.27), the full revenue screens per day/month/year/service/branch, customer value, data-protection checks, audit log screen

### Later (not in scope now)
WhatsApp channel, appointment booking, parts and inventory, monthly report, customer approval for repairs, document expiry reminders, referral tracking, sales reps, fleet plan.

---

## 7. Open decisions (confirm before the phase that needs them)

| Decision | Default used in docs | Needed by |
|---|---|---|
| Staff login identifier | email + password | Phase 1 |
| Subscription price | **Confirmed 2026-11-09:** $200/year, +$100 per extra branch, paid in cash or by Visa card (renamed from Whish, step 7.6); defaults in `system_settings`, editable by the admin | Phase 5 |
| Reminder lead time | 500 km (fixed since step 7.28) or 7 days before due (set per garage by Gearva) | Phase 4 |
| Default daily km for a car with no history | **Confirmed 2026-10-23:** 35 km/day, a constant in `contracts` until `system_settings` exists (Phase 5); a garage can override it with `garage_settings.defaultDailyKm` | Phase 2 |
| Daytime sending window | 09:00 to 20:00 garage time | Phase 4 |
| Fair-use message cap per garage | 2,000 reminder emails per month by default; a system setting the admin changes from real cost data (step 5.3) | Phase 5 |
| VAT on invoices | **Decided 2026-11-02:** off by default; a garage setting turns it on after its accountant confirms | Phase 3 |
| Owner app login | **Decided 2026-12-15 (step 7.23):** phone number or email + a password the customer creates in the app the first time; no invite and no one-time code (before: email + password through an invite link, 2026-11-15). Garage staff also sign in with a phone or email, and create their password through a one-time link by WhatsApp or email (step 7.24). flow.md 2.2, 2.4 |

---

## 8. Testing

- `npm test` runs every test (unit tests and API tests against a real database).
- `npm run test:tenancy` is mandatory in CI and must never be skipped. It runs the RLS guard rails (`packages/database/test/rls.test.ts`) and the endpoint suites: `apps/api/test/tenancy.spec.ts` (garage A against garage B, every `/v1` route) and `apps/api/test/tenancy-owner.spec.ts` (an owner against another owner, every `/mobile/v1` route, step 6.2). Each lists the routes the API serves and fails if one has no case, so a new endpoint cannot ship without one.
- Tests never use the development database. Both commands first recreate `<database>_test` (for example `gearva_test`) with every migration applied (`npm run test:prepare -w @gearva/database`), and the test setup points all three connection URLs at it and Redis at database 1. It also gets the global service types (the same list as `npm run db:seed`), so tests see what a real install has. The migrator role needs `CREATEDB` for this (set by `docker-init.sh` locally and by CI).
- CI (`.github/workflows/ci.yml`) runs `lint`, `typecheck`, `test` and `test:tenancy` on every push to `main` and every pull request, with Postgres and Redis as service containers.
- Pure logic with edge cases must have unit tests: next-change calculation, estimated km, km/miles conversion, invoice number allocation (including concurrent requests), reminder dedupe.
- Run migrations against a real Postgres in tests (no SQLite, no mocks for the database).

---

## 9. Deployment on Render

Everything runs on **Render**, managed from one dashboard, and is defined in `render.yaml` (a Blueprint). Render is chosen to avoid server work. The code stays host-independent, so it can move to a VPS later if costs matter. The first deployment, step by step, is in `docs/deploy.md`.

### Services (one Render workspace, region Frankfurt)

| Render service | Type | Domain | Notes |
|---|---|---|---|
| `gearva-api` | Web Service (Node) | `api.gearva.online` | Health check `/health`. Runs the migrations and the seed at every start, then the API (with its BullMQ workers and Chrome for PDFs) |
| `gearva-garage-web` | Web Service (Node) | `gearva.online` (and `www`), `app.gearva.online` | Next.js (V1): the website on `gearva.online`, the garage app on `app.gearva.online` (one service, split by address since step 7.9) |
| `gearva-admin` | Web Service (Node) | `admin.gearva.online` | Next.js (V2), separate service and domain |
| `gearva-db` | Render Postgres 17 | n/a | Three roles, made once with `npm run bootstrap:render -w @gearva/database` (database.md 6.1) |
| `gearva-redis` | Key Value (Redis-compatible) | n/a | BullMQ and rate limits. `noeviction`, reachable only inside Render |
| `gearva-worker` (later) | Background Worker | n/a | Runs `worker.ts` once the BullMQ jobs become heavy. Until then workers run inside the API process |

Outside Render: **Resend** sends the emails (`EMAIL_ADAPTER=resend`), and **Cloudflare R2** keeps logos and invoice PDFs (`FILES_ADAPTER=s3`, bucket `gearva-files`). The domain's DNS stays where the domain was bought.

Keep **one repo**. Every service builds from the repo root, with no root directory set.

### How it deploys
1. **Build** (each service): `npm ci --include=dev && npx turbo run build --filter=<workspace>`. `--include=dev` because `NODE_ENV=production` would otherwise skip TypeScript, the Nest CLI and the Prisma CLI.
2. **Start:** the API runs `npm run start:render -w @gearva/api`: `prisma migrate deploy` (as `gearva_migrator`), the seed (super-admin and global service types; existing rows are kept), then `node dist/main.js`. The free plan has no pre-deploy command, so migrations run here; on a paid plan they can move to the pre-deploy command. The web apps run `next start`.
3. **Settings:** shared ones (`NODE_ENV`, `NODE_VERSION`, `PROXY_SECRET`) in the environment group `gearva-shared`; the rest on each service. Secrets are generated by Render (`JWT_ACCESS_SECRET`, `TOTP_ENCRYPTION_KEY`, `PROXY_SECRET`) or typed in once (`sync: false`). Never commit secrets.
4. Deploys happen automatically on every push to `main`. Use a separate Render project or branch for staging if you need one.
5. **Domains:** `API_URL=https://api.gearva.online` for the two web apps, `APP_URL_GARAGE=https://gearva.online` for the links in emails, `APP_URL_ADMIN=https://admin.gearva.online` for the link in the new-application email (step 7.1). Login cookies are host-only and travel through each web app's forwarding (section 5.2), so they work on any domain.

### Decisions and checks
- **Postgres roles (checked 2026-11-11 on a Postgres set up like Render's):** Render gives a database user that is not a superuser. `bootstrap:render` creates the three roles from your computer, with the External Database URL, and prints the API's three connection URLs (internal host). If the host refuses `BYPASSRLS`, `gearva_platform` is made without it: every table with RLS has a `platform_access` policy for that role (database.md 6.1), so it works either way. The whole test suite passes with `gearva_platform NOBYPASSRLS`.
- **Puppeteer:** `PUPPETEER_CACHE_DIR` points inside the project, so the Chrome downloaded during `npm ci` is still there at runtime. The web apps skip the download. If Chrome does not start on Render, deploy the API with a Dockerfile instead.
- **Starting free (decision 2026-11-05):** the first version runs on free plans for test users, and moves to paid plans before a real garage uses it. The plan of each service can be changed later without rebuilding anything. Free-plan limits (Render docs, 2026-11-11):
  - Services sleep after 15 minutes without visitors and take about a minute to wake. The hourly jobs (reminders, garage expiry) only run while the API is awake.
  - The free Postgres (1 GB) is **deleted 30 days after it is created**, with 14 days of grace to upgrade. Take the smallest paid plan before that, or the data is lost.
  - The free Key Value (25 MB) keeps nothing across restarts: queued jobs are lost, and the hourly jobs are set up again at start.
  - Each service has 512 MB, which may be tight for the API with Chrome. No shell and no pre-deploy command.
  - The Hobby workspace includes 2 custom domains; each further one costs about $0.25 a month.
- **Files:** logos and invoice PDFs live in R2, never on Render's disk, which is wiped on every deploy and every free-plan spin-down.
- **Real client IPs (found in the 2026-10-23 review, done in the deploy step):** browsers reach the API through the web apps' forwarding, so Render's proxy sees the web app, not the visitor. Each web app's `proxy.ts` sends the visitor's address (`cf-connecting-ip`, set by Render's Cloudflare edge, or else the last `X-Forwarded-For` entry) in `x-gearva-client-ip`, together with `PROXY_SECRET`. The API uses it only with the right secret (`app.setup.ts`), so rate limits, sessions and audit rows get the visitor's IP, and nobody can choose their own. `PROXY_SECRET` is required in production. After the first deployment, check that a new admin session shows your own IP.
- **Production settings:** `NODE_ENV=production` on every service (auth cookies are only `Secure` in production, and the seed refuses demo data there), `JWT_ACCESS_SECRET` of 32+ characters, and security headers on both web apps in `next.config.ts` (`X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`, `Strict-Transport-Security`).
- **Backups:** turn on the database plan's backups and **test a restore** before the first real garage goes live. Optionally also run a nightly `pg_dump` to object storage.
- **Files:** keep invoice PDFs and photos in object storage (Cloudflare R2), not on Render's disk, which is lost on redeploy unless you attach a paid disk.
- **Monitoring:** Sentry for errors, plus an uptime monitor on `/health`.
- **Real client IPs (found in the 2026-10-23 review):** browsers reach the API through the web apps' forwarding, and Next.js does not add the visitor's IP. With `trust proxy` set to 1 the API would see the web app's IP for every user, so all garages would share one rate limit (120 requests and 10 logins per minute) and audit rows would show the wrong IP. Before going live: keep the API reachable only from the two web apps (Render private network, or reject requests without a shared secret header) and set `trust proxy` to the real number of hops, then check `req.ip` in an audit row.
- **Production settings:** `NODE_ENV=production` on every service (auth cookies are only `Secure` in production, and the seed refuses demo data there), `JWT_ACCESS_SECRET` of 32+ characters, and security headers on both web apps in `next.config.ts` (at least `X-Frame-Options: DENY` / `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`).
- **Emails stuck in `QUEUED`:** a notification row is written in the request's transaction and queued in Redis after commit. If Redis fails in between, the row stays `QUEUED` (the request still succeeds and the failure is logged, step 1.8). Phase 4's retries must include a job that re-queues old `QUEUED` rows; until then, check for them after any Redis outage.

### Expected cost
On the free plans (the start): about $0.50 per month for the two custom domains beyond the included two. Paid, roughly $30-45 per month for three small services, Postgres and Redis. A larger API plan for Puppeteer adds about $20. Check Render's pricing page for current prices.

---

## 10. Working rules for AI assistants (Claude, etc.)

1. Read `README.md`, `flow.md` and `database.md` before coding. Work on **one roadmap phase at a time** and stop at its "Done when".
2. Before writing a module, state which section of `flow.md` and `database.md` it implements. If the docs are unclear or wrong, ask or propose a doc change first.
3. Never query a tenant table outside the tenant context. Never take `garageId` from client input.
4. Add the tenant-isolation test for every new endpoint in the same change.
5. Put shared schemas and types in `packages/contracts` first, then use them in api and web.
6. No hardcoded UI strings, no `ml-`/`mr-` classes, no floats for money, no deleting invoices.
7. Keep changes small and runnable: after each step the app must start and tests must pass.
8. Do not add dependencies, packages or folders that the current phase does not need.
