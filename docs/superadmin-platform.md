# Staffloom Platform Console (super admin): audit and plan

This document records what the super admin side was before the platform console, the decisions behind the new design, and the phases it is built in. It is the reference for anyone extending `/superadmin`.

## 1. What existed (audit, December 2026)

| Area | Before | Files |
|---|---|---|
| Sign-in | One account from env (`SUPERADMIN_EMAIL` + `SUPERADMIN_PASSWORD_HASH`, dev fallback `superadmin@nexora.in` / `Admin@12345`). Also accepted on the workspace `/api/auth/login` (answers `superAdmin: true`, which the Android app refuses and logs out of). | `lib/auth/superAdminCredentials.ts`, `api/superadmin/login`, `api/auth/login` |
| Session | Stateless 8 h JWT `{ sub: "superadmin" }` in `erp_sa_token`, signed with `SA_JWT_SECRET` (falls back to the app secret). No revocation, no MFA, no per-admin identity. | `lib/auth/superAdminTokens.ts`, `superAdminContext.ts`, `middleware.ts` (cookie presence only) |
| Authorization | Any valid token can do everything. | every `api/superadmin/**` route calls `getSAContext()` |
| Companies | List (all rows, client filtered by status), create (`provisionWorkspace`), detail with status / products / plan / employee limit / expiry PATCH, owner password reset, read-only user list. | `api/superadmin/companies/**`, `services/provisioningService.ts` |
| Subscription | Four fields on `Business`: `products`, `plan` (free text, presets TRIAL/STARTER/GROWTH/ENTERPRISE), `maxEmployees`, `subscriptionEndsAt`. **Enforced** at login and token refresh (`workspaceAccess()` in `authService.ts`), per permission (`requirePermission` + `lib/products.ts`) and on employee create / import / restore. No prices, no history, no billing. | `models/Business.ts`, `lib/products.ts` |
| Audit | Changes written to the *workspace's* `AuditLog` (module `superadmin`, `userId: null`). No platform-level log, no actor. | `services/auditService.ts` |
| UI | Top bar + four pages using `sa*` classes in `globals.css`. | `app/superadmin/**` |

What does not exist anywhere in the repo: payments, invoices for the platform, support tickets, platform notifications, health monitoring, Redis, a job queue. The app runs as one Node process under pm2, with MongoDB as its only infrastructure.

## 2. Decisions

1. **Keep enforcement where it is.** `Business.products / plan / maxEmployees / subscriptionEndsAt / status` stay the fields login, refresh and the employee limit read. Every new module (subscriptions, entitlements) writes them in the same transaction, so nothing on the workspace side or in the Android app changes.
2. **Separate identity, separate collections.** Platform admins live in `PlatformAdmin`, never in `User`; their sessions in `PlatformSession`; their log in `PlatformAuditLog`. No platform model has a `businessId` that a workspace query could reach, and no workspace route accepts the platform cookie.
3. **The env account becomes the Platform Owner.** On its first sign-in it is stored as an admin with the `PLATFORM_OWNER` role. Until the owner sets a password in the console, the env password stays the password, so existing servers keep working. `node scripts/superadmin-reset.mjs` clears the owner's console password and MFA (back to env) if it is ever lost.
4. **Sessions are stateful.** The JWT carries a session id; every platform API checks the session row (revocation, idle timeout, IP allowlist). Proxy only does the optimistic cookie check.
5. **MFA is TOTP** (RFC 6238, node `crypto`, no new dependency). Secrets are encrypted at rest with AES-256-GCM (`PLATFORM_ENCRYPTION_KEY`, else derived from `SA_JWT_SECRET`). Recovery codes are stored hashed.
6. **No access to business records.** The console reads counts and metadata (users, active employees, last sign-in, storage used), never invoices, stock, payroll or attendance, and never the workspace's `AuditLog` contents. There is no impersonation.
7. **Nothing fake.** A sidebar entry exists only when its module works. Health shows only what the server can measure itself. Payment gateways appear only once configured; until then payments are recorded by hand.
8. **Money is `decimal.js` / `Decimal128`**, as in the rest of Staffloom. Tax rates are configuration, never constants.

## 3. Phases

Each phase ends with `npm run typecheck`, `npm run lint`, `npm test` passing and the workspace login checked unchanged.

### Phase 1: Foundation (done)
- Platform admins, roles (Platform Owner, Super Admin, Finance Admin, Customer Support, Technical Operations, Read Only Analyst, plus custom), permission catalog checked on every API.
- Stateful sessions, lockout, login history, suspicious sign-in flag (new IP), TOTP MFA with recovery codes, password change, active sessions with force logout, IP allowlist.
- Immutable `PlatformAuditLog` with search, filters and CSV export.
- New shell: collapsible sidebar, top bar, Ctrl/Cmd + K command palette with organization search.
- Executive dashboard from real data: organization KPIs, registration trend, product adoption, plan and country mix, monthly active users (workspace sign-ins), upcoming renewals, pending verifications, recent admin activity, database health.
- Organizations: server-paged list with search and filters (status, trial, expired, product, plan, country, registration and renewal dates), CSV export; detail with Overview, Business information, Products & subscription, Users, Usage & limits, Activity, Security tabs; edit details, suspend / activate, plan / products / limit / expiry / trial, owner password reset, internal notes, tags, account manager.

### Phase 2: Monetization
Subscription plans with prices (monthly / annual, currency, limits, products, trial and grace days); organization subscriptions with a lifecycle (trial → active → past due → paused / expired / cancelled) and history; manual renewal, extension, plan migration, custom price, discounts and coupons; platform invoices with configurable GST (CGST + SGST / IGST from BondByte's state), PDF; manual payments (idempotent), credit notes and refunds; revenue dashboard (MRR, ARR, collected, outstanding) feeding the executive dashboard; daily expiry enforcement job.

### Phase 3: Product operations
Feature entitlement service (ERP: inventory, POS, sales, purchase, accounting, reports, barcode, multi-branch; HRMS: employees, attendance, leave, payroll, geofencing, claims, advances, recruitment, reports) mapped to permission modules and enforced next to the product check; plan defaults with per-organization overrides; adoption and usage analytics; onboarding checklist computed from real setup state.

### Phase 4: Customer operations
Support tickets (tenant-aware: workspace users raise and see only their own business's tickets; agents assign, prioritise, reply, add internal notes, SLA timers, escalation); customer success (configurable health score from sign-ins, active users, payment status, tickets and renewal; follow-ups; account managers); communications (email and in-app templates, segments, scheduled announcements, delivery log, preview and test send).

### Phase 5: Enterprise operations
System health (API latency and error rate sampled in-process, MongoDB status, SMTP check, storage, job runs), incidents and maintenance mode with a workspace banner, deployment history from the git revision; platform settings (BondByte company and legal details, invoice numbering, tax rules, encrypted provider secrets); retention and controlled organization deletion (schedule, grace period, export, purge).

### Phase 6: Advanced analytics
Cohorts, churn, renewal performance, LTV, ARPA, collection, filters and Excel / CSV export.

## 4. Permissions (platform)

Phase 1: `overview.view`, `orgs.view | create | edit | subscription | suspend | owner-password | security | export`, `admins.view | manage`, `roles.manage` (Platform Owner only), `security.view | manage`, `audit.view | export`; later `subscriptions.*`, `billing.*`, `products.*`, `support.*`, `success.*`, `comms.*`, `health.view`, `settings.*`, `analytics.view`. The Platform Owner holds `*` and cannot be edited, disabled or removed by anyone else.

## 5. Phase 1: where things are

| Area | Files |
|---|---|
| Models | `src/models/platform.ts` (PlatformAdmin, PlatformRole, PlatformSession, PlatformLoginEvent, PlatformAuditLog, PlatformSetting, PlatformOrgProfile, PlatformOrgNote) |
| Sign-in, sessions, MFA | `src/lib/platform/auth.ts`, `account.ts`, `totp.ts`, `crypto.ts`, `settings.ts`; tokens `src/lib/auth/superAdminTokens.ts`, cookies `superAdminContext.ts` |
| Permissions, admins, roles | `src/lib/platform/permissions.ts`, `admins.ts` |
| Audit | `src/lib/platform/audit.ts`, `auditQuery.ts` |
| Organizations, dashboard, health | `src/lib/platform/orgs.ts`, `dashboard.ts`, `health.ts`, `query.ts` |
| APIs | `src/app/api/superadmin/**` (every route calls `requirePlatform(req, "<permission>")`) |
| Screens | `src/app/superadmin/**` (shell and shared UI in `_components/`, styles in `console.css`) |
| Recovery | `scripts/superadmin-reset.mjs`: puts the owner back on the server password, clears MFA, lockout, sessions and the IP allowlist |
| Tests | `test/platformConsole.integration.test.ts`, `test/platformConsole.unit.test.ts` |

