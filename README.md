# Staffloom

Staffloom is a multi-tenant business platform for Indian manufacturers, wholesalers and retailers, with deep support for garments. It has two products, sold separately or together in one workspace:

- **ERP**: sales, purchase, stock, point of sale, customer engagement, cash and bank, and double-entry accounts, with GST built in.
- **HRMS**: employees, attendance, leave, payroll, contract labour, letters and statutory returns.

It is built with Next.js 16 (App Router), React 19, TypeScript and MongoDB.

| Document | What it covers |
|---|---|
| **README.md** (this file) | What the application does and how to run it |
| [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) | Architecture, rules and step-by-step playbooks for changing the code |
| [HRMS_README.md](HRMS_README.md) | The HRMS product in detail: selling accounts, setup, payroll rules, self-service |
| [USER_AND_SUPERADMIN_README.md](USER_AND_SUPERADMIN_README.md) | What the super admin portal does, and what each kind of user (owner, HR, staff, employee) gets in a workspace |

---

## Contents

1. [What's in the application](#1-whats-in-the-application)
2. [Tech stack](#2-tech-stack)
3. [Getting started](#3-getting-started)
4. [Environment variables](#4-environment-variables)
5. [Scripts](#5-scripts)
6. [Project structure](#6-project-structure)
7. [How it is built](#7-how-it-is-built)
8. [Testing and quality checks](#8-testing-and-quality-checks)
9. [Deployment](#9-deployment)
10. [Mobile app](#10-mobile-app)

---

## 1. What's in the application

### Workspaces, products and access

- **Sign-up and sign-in**: businesses sign up for ERP themselves, with an email OTP. People sign in with their email and password. Sessions use a 15-minute access token and a rotating 30-day refresh token in secure cookies, and accounts lock after repeated failed sign-ins.
- **Admin portal** (`/superadmin`): the product owner creates workspaces, chooses ERP, HRMS or both, and sets the plan, employee limit and subscription end date. From here they can also suspend a workspace or reset its owner's password. The console has its own administrators and roles, two-step verification, session control, an IP allowlist and an audit log that can't be edited.
- **Roles and permissions**: every menu and sub-menu has its own permission. Roles are granted menu by menu in the role editor, and every API checks permissions on the server. Users can also be limited to certain branches and warehouses.
- **Approvals**: you can set up approval schemes with up to 3 stages for documents (sales, purchase, leave, claims, payroll and more). You can also require approval for direct changes to masters, settings and salaries, so one person makes a change and another checks it. Approvers decide from one queue, and a bell shows new notices.
- **Audit trail and Recover**: every change is logged with its before and after values. Deleted masters and edited records can be restored from `/recover`.

### ERP

| Area | What you can do |
|---|---|
| **Parties** | Buyers, vendors, sales agents (commission) and logistics partners (e-way bill transporter ID) |
| **Catalog & stock** | Products with size/colour variant matrices, categories, brands, units, store sections, size & colour sets and product bundles. View stock on hand, stock audits and the stock movement ledger, and print barcode labels |
| **Selling** | Quotation → Sales Order → Dispatch Note (stock out) → Sales Invoice → Customer Return (stock in) / Credit Note |
| **Buying** | Purchase Order → Goods Received (stock in) → Vendor Bill → Vendor Return (stock out) / Debit Note |
| **Store counter (POS)** | Open and close counter sessions with cash counts, scan barcodes, apply line discounts, coupons and memberships, take split payments (cash, card, UPI), issue counter refunds and print thermal or A4 receipts |
| **Engagement** | Promo codes, member plans, price offers, reward points and customer feedback |
| **Cash & bank** | Money received and paid against invoices (split across invoices or kept on account), linked bank accounts, bank activity, business expenses and bank statement matching |
| **Books** | Chart of accounts, journal entries, general ledger, trial balance and profit & loss. Invoices, payments and notes post balanced vouchers automatically |
| **Analyze** | A report library (sales and purchase books, line items, GST by HSN, stock position, party statements, product performance) with column choice and Excel/CSV export. There is also a dashboard and plain-language deep dives into sales, buying, stock, buyers, vendors and cash & dues |
| **Setup** | Numbering series per document and financial year, GST slabs, credit terms, extra charges, print templates (A4, A5, thermal), accounting years and defaults per module |

How the document chains behave:

- Converting a document carries its lines forward and links the two documents.
- Delivered and invoiced quantities roll up to the order, so you cannot over-deliver or over-invoice.
- The server calculates every total, splitting GST into CGST + SGST within a state or IGST between states.
- Posted documents are locked. To undo one you cancel it, which reverses its stock and ledger entries.

### HRMS

| Area | What you can do |
|---|---|
| **People** | Employee master with history (revisions, promotions, transfers), directory, org tree, departments, designations, grades, assets and announcements |
| **Time & leave** | Daily and monthly attendance with Excel import, shifts, shift rotation, a day-wise shift roster, holiday calendars, regularization requests, leave groups by grade, leave balances (with an upload sheet) and a leave calendar |
| **Payroll** | Salary structures and custom salary heads, payroll runs (draft → approved → paid) with PF, ESI, PT and TDS. Also variable pay, payroll holds, arrears, attendance incentive, gratuity, full & final settlement, salary slip PDFs and payroll journal entries |
| **Advance & claim** | Advance requests, loans repaid through payroll, and expense claims paid with payroll, in cash or by bank, or set off against an advance |
| **Contract labour** | Contractors and sub-contractors, workers, daily and monthly attendance, a muster roll, overtime, labour incentive and contractor payroll with wage sheets |
| **Talent & letters** | Job openings, candidates and appraisals. Letter templates with placeholders, and numbered letters that never change once issued |
| **Reports** | Salary register, PF ECR file, ESI, bank transfer sheet, statutory forms (10, 12, 15, 16 leave book) and more. A custom report builder lets you combine any of these fields |
| **Self-service** | Employees punch in and out, view their attendance, apply for leave, download payslips, raise claims and request advances. Reporting managers decide leave for their team |

See [HRMS_README.md](HRMS_README.md) for the full HRMS guide.

### Everyday use

- **Every list** has search, per-column filters (`>100`, `10-20`, `from..to`), column choice, Excel/CSV export, import with a template and preview, bulk actions and row actions.
- **Dates in every spreadsheet** read DD-MM-YYYY.
- **Keyboard**: `Ctrl + K` jumps to any screen or record, `Alt + N` creates a new record, `Ctrl + S` saves, `Ctrl + F` searches and `Ctrl + /` lists every shortcut.
- **Help**: a **?** next to a screen's title explains how that screen works. Guided tours walk through whole processes such as payroll setup and the monthly payroll.

---

## 2. Tech stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router, Route Handlers, Server and Client Components), React 19, TypeScript 5 |
| UI | MUI 9, ECharts, driver.js (tours), design tokens in `src/app/globals.css` |
| Database | MongoDB with Mongoose 9. **A replica set is required** because writes use multi-document transactions |
| Auth | JWT access token and rotating opaque refresh token, bcrypt, email OTP (nodemailer) |
| Validation | Zod 4 on every endpoint, import and form |
| Money | `Decimal128` in the database, `decimal.js` in code. Floating-point numbers are never used for money |
| Files | ExcelJS (`.xlsx`), CSV, pdf-lib (payslips, wage sheets, barcode labels) |
| Tests | Vitest, mongodb-memory-server |

---

## 3. Getting started

### Prerequisites

- **Node.js 22** (the version CI and the deploy use)
- **MongoDB running as a replica set**: either MongoDB Atlas (every Atlas cluster, including the free tier, is a replica set) or a local single-node replica set

To run a local single-node replica set:

```bash
mongod --replSet rs0 --dbpath <data-folder>
mongosh --eval "rs.initiate()"     # once, the first time
```

### Install and run

```bash
npm install
cp .env.example .env.local         # then fill in the values (see below)
npm run dev
```

Open <http://localhost:3000>.

### First sign-in

1. Go to `/register` and create a business. In development, if SMTP is not set, the OTP is printed in the server console.
2. Verify the OTP. The workspace is created with a financial year, a branch, a warehouse and an Owner role.
3. To try HRMS, sign in to the admin portal at `/superadmin/login` and add HRMS to the workspace. In local development with nothing configured, use `superadmin@nexora.in` / `Admin@12345`.

To fill a workspace with realistic data, start the app and run `npm run seed:demo` (see [Scripts](#5-scripts)).

---

## 4. Environment variables

Copy `.env.example` to `.env.local`. **Never commit `.env.local`.**

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | Connection string. It must point to a replica set |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Two different random secrets. Generate each with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `JWT_ACCESS_TTL_SECONDS`, `JWT_REFRESH_TTL_SECONDS` | Token lifetimes (default 900 and 2592000 seconds) |
| `OTP_*` | OTP lifetime, maximum attempts and resend limits |
| `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_LOCKOUT_MINUTES` | Account lockout |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Email for OTPs and password resets. If unset in development, codes are printed to the console. In production they are required |
| `COOKIE_SECURE` | Set to `false` only when serving over plain HTTP (no domain or certificate) |
| `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD_HASH`, `SA_JWT_SECRET` | Admin portal sign-in (the Platform Owner). The bcrypt hash is required in production |
| `PLATFORM_ENCRYPTION_KEY` | Optional, 32+ characters: encrypts console secrets such as two-step keys. Without it, a key derived from the console signing secret is used. Changing it (or, without it, changing the signing secret) makes existing two-step setups stop working; recover with `scripts/superadmin-reset.mjs` |

---

## 5. Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Starts the development server |
| `npm run build` / `npm start` | Builds for production and serves the build |
| `npm run typecheck` | Generates route types and runs `tsc --noEmit` |
| `npm run lint` | Runs ESLint |
| `npm test` | Runs the Vitest suite (`test/`) |
| `npm run seed:demo` | Seeds connected demo data **through the app's own API**, so it passes the same validation, numbering, stock posting and audit logging as real input. The app must be running and the account must already exist. Use `--base <url>` and `SEED_DOMAIN` / `SEED_EMAIL` / `SEED_PASSWORD` to target another server or tenant |
| `npm run migrate` | Runs pending one-off data migrations from `migrations/`, each once, in filename order |
| `node --env-file=.env.local scripts/set-password.mjs <email> <password>` | Sets a user's password directly, for when SMTP is not set up yet |
| `node scripts/copy-db.mjs` | Copies a whole database to another server (for example local → Atlas). Set `SOURCE_URI` and `TARGET_URI` first |
| `node scripts/export-app-forms.mjs [app folder]` | Writes the form definitions the mobile app bundles (see [Mobile app](#10-mobile-app)) |

---

## 6. Project structure

```
src/
  app/
    (app)/               Signed-in screens
      navigation.ts      Single source for the sidebar, permissions per route, breadcrumbs, Ctrl+K
      [resource]/        Generic list / form / print screens for masters, documents and payments
      pos/  hr/  reports/  analysis/  approvals/  settings/  …   Bespoke screens
    api/                 Route handlers (auth, masters, documents, pos, hr, accounting, superadmin, …)
    login/  register/  verify-otp/  forgot-password/  superadmin/   Public and admin-portal pages
  components/            Shared UI: ui/ (PageHeader, Modal, Toast…), table/, resource/, print/, hr/, help/
  lib/
    auth/                Tokens, auth context, permission catalog, role upgrades
    resources/           Generic master framework (registries, handlers, UI config)
    documents/           Generic sales/purchase document framework (registry, workflows, totals)
    accounting/          Chart of accounts, vouchers, automatic postings
    services/            Stock, numbering, audit and other shared services
    pos/  hr/  approvals/  recover/  reports/  export/  import/  …
  models/                Mongoose schemas
test/                    Vitest unit and integration tests
scripts/                 Seed, migration runner and admin utilities
.github/workflows/       CI and deploy
```

---

## 7. How it is built

Requests flow through the same layers:

```
Route handler (src/app/api/**/route.ts)
   ↓ withApiHandler(): errors, DB connection
   ↓ getAuthContext() + requirePermission()
Service (src/lib/**): business rules, numbering, transactions
   ↓
Models / TenantRepository (src/models/**): Mongoose schemas
   ↓
MongoDB (replica set)
```

These rules hold everywhere:

1. **Tenant isolation**: all tenant data carries `businessId`, and every query filters on it.
2. **Exact money**: all money is calculated with `decimal.js` and stored as `Decimal128`. JavaScript number arithmetic is never used for money.
3. **Transactions**: any write that touches more than one collection runs in a MongoDB session transaction.
4. **Append-only ledgers**: stock moves through inventory transaction rows, and accounts through balanced vouchers. Posted documents are cancelled, never deleted.
5. **Soft deletes for masters**, so old documents still resolve.

Most screens come from two generic frameworks:

- **Masters**: one registry entry gives a master its API, list, form, filters, import and export.
- **Documents**: one registry entry plus a workflow gives a document its numbering, form, conversion, stock posting and print.

Read [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) before changing code. It covers every subsystem and has playbooks for adding a master, a document type, an API or a screen. Note that this version of Next.js differs from older ones: see [AGENTS.md](AGENTS.md).

---

## 8. Testing and quality checks

Run all four before you push. CI runs the same checks on every PR and on every push to `main`:

```bash
npm run typecheck
npm run lint        # errors fail the build; warnings don't
npm test
npm run build
```

Integration tests start an in-memory MongoDB replica set with `mongodb-memory-server`, so they need no database of your own.

---

## 9. Deployment

`.github/workflows/deploy.yml` deploys every push to `main` that passes the checks:

1. Connects to the server over SSH and runs `git reset --hard origin/main`. It runs `npm ci` only when `package-lock.json` changed.
2. Builds into `.next-build` (`NEXT_DIST_DIR`), so the live build keeps serving during the build.
3. Runs pending migrations (`npm run migrate`).
4. Swaps `.next-build` → `.next` and runs `pm2 reload`.

If the build or a migration fails, the old build keeps serving.

The workflow needs these repository secrets: `SERVER_HOST`, `SERVER_USER`, `SERVER_SSH_KEY`, `SERVER_PORT` (default 22), `APP_PATH` (the server checkout) and `PM2_APP_NAME` (default `nexora`).

The server reads its own `.env.production` / `.env.local`.

> The in-memory rate limiter (`src/lib/http/rateLimit.ts`) is per process. Move it to a shared store such as Redis before running more than one instance.

---

## 10. Mobile app

The Staffloom Android app is a Flutter project kept in a separate folder (`../Nexora`). It uses this application's API, so changes to API response shapes affect it.

The app's create and edit screens are generated from this codebase. After changing a master, document or settings form, run:

```bash
node scripts/export-app-forms.mjs ../Nexora
```

Then rebuild the app.
