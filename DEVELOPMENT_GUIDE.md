# NEXORA ERP — Architecture, System Analysis & Task Completion Guide

> **Primary Reference Document** for understanding the codebase, backend and frontend architecture, data flows, and implementing new features or completing tasks with strict consistency.

---

## 1. Executive Summary & Tech Stack

**NEXORA** is a multi-tenant, production-grade platform with two products, sold separately or together: an Enterprise Resource Planning (ERP) system for manufacturers, wholesalers and retail traders (with deep support for garments), and an HRMS for people, attendance, leave and payroll. It is designed around strict financial accounting principles, Indian GST compliance, multi-document ACID transactions, and extensible generic frameworks.

### Technology Stack
- **Framework & Runtime**: Next.js 16 (App Router, Route Handlers, Server & Client Components), React 19, TypeScript 5.
- **Database & ODM**: MongoDB with Mongoose 9. **Requires a Replica Set** (local `rs0` or MongoDB Atlas) for multi-document session transactions.
- **Authentication**: JWT access token (15-min TTL) + rotating opaque refresh token (30-day TTL) in secure HTTP cookies; email/console OTP verification; account lockout protection.
- **Validation**: Zod (v4) schemas across all endpoints, imports, and forms.
- **Financial Precision**: MongoDB `Decimal128` at persistence layer; `decimal.js` at runtime. **Zero floating-point numbers** for financial data.
- **Reports & Export/Import**: ExcelJS (`.xlsx`), CSV streaming, `pdf-lib` for barcode and A4/A5/thermal document printing. Every date in every spreadsheet reads **DD-MM-YYYY** (`src/lib/format/excelDate.ts`): the exporter writes real Excel dates with `dd-mm-yyyy` / `dd-mm-yyyy hh:mm` formats, also for `yyyy-mm-dd` / ISO values in untyped columns, and converts dates in titles and filter notes; import templates show date examples as DD-MM-YYYY (`type: "date"` fields), and `parseDay` reads DD-MM-YYYY, dd/mm/yyyy and yyyy-mm-dd.
- **Testing**: Vitest 5, `mongodb-memory-server`.

---

## 2. Core Architectural Principles (Never Violate)

1. **Tenant Isolation by Construction**:
   - Every tenant-scoped entity carries `businessId: Types.ObjectId`.
   - Never call bare `Model.find()` directly on tenant data. Use `TenantRepository` or explicitly filter by `businessId: ctx.businessId`.
2. **Deterministic Financial Arithmetic**:
   - Never use JavaScript numbers (`+`, `-`, `*`, `/`) for money, taxes, or discounts.
   - Always wrap values in `new Decimal(val)`, compute with `toDecimalPlaces(2, Decimal.ROUND_HALF_UP)`, and serialize to MongoDB using `toDecimal128()`.
3. **Transaction Safety (ACID)**:
   - Any operation touching more than one collection (e.g. document posting + stock update + general ledger voucher + source order rollup) **must** run inside a Mongoose `ClientSession` (`session.withTransaction(...)`).
4. **Append-Only Auditing and Ledgers**:
   - Stock does not just get edited; it moves via `inventoryTransactions` ledger rows and updates `StockBalance`.
   - Accounting postings are recorded as balanced double-entry vouchers in the `Voucher` collection.
   - State mutations record before-and-after snapshots in `AuditLog`.
5. **No Blind Deletions**:
   - Masters are soft-deleted (`status: "DELETED"` or `isDeleted: true`) so historical transactions do not break.
   - Draft documents may be hard deleted; posted documents can only be **Cancelled**, which creates reversing ledger entries.

---

## 3. Backend Architecture & Design

### Layered Architecture
```
Next.js Route Handler (`src/app/api/**/route.ts`)
       ↓ withApiHandler() (Error handling, DB connect, duplicate key catch)
       ↓ getAuthContext() + requirePermission()
Service Layer (`src/lib/services/**`, `src/lib/documents/service.ts`, `src/lib/pos/service.ts`, etc.)
       ↓ Business logic, validations, sequence numbering, session transactions
Repository & Models (`src/lib/repositories/TenantRepository.ts`, `src/models/**`)
       ↓ Mongoose schemas with Decimal128, indexes, and soft-delete scopes
MongoDB Database (Replica Set)
```

### Key Subsystems & Modules

#### A. Multi-Tenancy, Auth & RBAC
- **Context Extraction**: `getAuthContext(req)` in API routes and `getServerAuthContext()` in Server Components verify JWTs and yield `userId`, `businessId`, `roleId`, `permissions`, `branchIds`, and `warehouseIds`.
- **Permission Catalog** (`src/lib/auth/permissionCatalog.ts`): Centralized list of `<module>.<action>` permissions. Owner role carries wildcard `*`. **Every menu entry has its own module**: each ERP report (`report-<key>.view`), HR report (`hr-report-<key>.view`), analysis screen (`analysis-<module>.view`) and settings screen (`settings-<section>.view/edit`, `hr-payroll-settings.*`, …); every sub-menu, steps included (Disburse Payroll `hr-payroll-disburse`, Leave Balances `hr-leave-balances`, Counter Refunds `pos-refunds`, My Leave `hr-self-leave`…), so the role editor shows one row per sub-menu (`test/permissions.test.ts` fails if a row covers two). An API shared by several screens accepts any of their rights with `requireAnyPermission` (e.g. the payroll run list: Generate / Approve / Disburse / Rollback); portal rights are `hr-self` and `hr-self-*` (`isSelfServiceKey`). A new screen needs its key in the catalog and in `ROUTE_PERMISSIONS` (`navigation.ts`), checked on the server; `test/permissions.test.ts` fails otherwise.
- **Role editor** (`src/components/admin/RoleEditor.tsx`, layout in `roleEditorLayout.ts`): built from `NAV_SECTIONS`, so roles are granted menu by menu, sub-menu by sub-menu, like the sidebar; rights no menu uses are listed last. `requires` on a module ticks the lookups its forms need.
- **Moving a screen onto its own permission**: bump `PERMISSIONS_VERSION` and add a `legacyGrantsV<n>()` entry to `LEGACY_GRANTS_BY_VERSION` saying which old keys opened it (e.g. v2: Employee Directory `hr-employee-directory.*` and Organization Tree `hr-org-tree.view` from `hr-employees.*`). A role only receives the grants of versions newer than its own `permissionsVersion`, so rights revoked after an earlier upgrade stay revoked. Roles with an older `Role.permissionsVersion` are upgraded once (`src/lib/auth/roleUpgrade.ts`: at sign-in, token refresh, `/api/auth/me` and the roles list), so nobody loses access and the new key can then be revoked on its own.
- **Tenant Isolation**: `TenantRepository<T>` enforces `businessId` as the first argument in all queries.

#### B. The Generic Resource Framework (Masters)
- **Files**: `src/lib/resources/registry.ts`, `src/lib/resources/extendedRegistry.ts`, `src/lib/resources/handlers.ts`.
- **How it works**: Instead of writing separate CRUD routes for every master entity, masters are registered with schema, filter fields, sort fields, search fields, and auto-code sequence.
- **Served endpoints**:
  - `GET /api/masters/[resource]` (Listing, pagination, filters, sorting, search).
  - `POST /api/masters/[resource]` (Creation with auto-generated code and audit log).
  - `GET /api/masters/[resource]/[id]` (Fetch single record).
  - `PUT /api/masters/[resource]/[id]` (Update record). An update changes only the fields it sends: Zod 4 fills `.default()` values even inside `.partial()`, so any partial update schema must be parsed through `onlySentFields(parsed, body)` (`src/lib/validation/partial.ts`), as `updateResourceRecord`, the document PATCH and the customer PATCH do.
  - `DELETE /api/masters/[resource]/[id]` (Soft delete).
  - `POST /api/masters/[resource]/export` (Excel/CSV export).
  - `POST /api/masters/[resource]/import/template`, `preview`, `commit`.
- **Covered Entities**: Vendors, Agents, Transporters, Categories, Brands, Units, Warehouses, Branches, Departments, Category-wise Variants, Combo Products, Coupons, Memberships, Discounts, Loyalty, Feedback, Bank Accounts, Tax Rates, Payment Terms, Additional Charges, Devices, Sales Targets.

#### Delete protection & Recover
- **Files**: `src/lib/recover/dependencies.ts` (one rule per resource key: what refuses a delete, what goes with it, what is unlinked), `src/lib/recover/store.ts`, `src/models/DeletedRecord.ts`, screen `/recover` (`recover.view`/`recover.restore`, Owner unless granted), `components/resource/DeleteDialog.tsx`.
- A resource with no rule deletes as before. The rule runs inside `deleteResourceRecord`; every delete saves a full copy in the same transaction, edits keep the old values (not employees). A new master with dependants needs a rule in `DELETE_RULES` (and its parent links in `PARENTS` in `store.ts`).

#### C. The Generic Document Framework (Sales & Purchase Chains)
- **Files**: `src/lib/documents/registry.ts`, `src/lib/documents/service.ts`, `src/lib/documents/workflows.ts`, `src/lib/documents/totals.ts`.
- **Chains Supported**:
  - **Sales**: Sales Quotation → Sales Order → Delivery Challan (Stock OUT) → Sales Invoice → Sales Return (Stock IN) / Credit Note.
  - **Purchase**: Purchase Order → Goods Receipt (Stock IN) → Purchase Invoice → Purchase Return (Stock OUT) / Debit Note.
- **Workflow State Machine**: Transitions are enforced strictly. Posted documents lock against field edits.
- **Automated Calculations**: Server computes gross amounts, discounts, GST split (CGST + SGST for intra-state, IGST for inter-state), shipping, and roundoffs via `computeDocumentTotals()`.
- **Conversion & Rollup Engine**:
  - `convertDocument()` carries lines forward to child documents.
  - Tracking of `deliveredQty` and `invoicedQty` rolls up atomically to the parent order.
  - Over-delivery and over-invoicing are mathematically blocked.

#### D. Inventory Ledger & Stock Service
- **Files**: `src/lib/services/stockService.ts`, `src/lib/inventory/`.
- **Models**: `StockBalance` (per business + warehouse + item + variantSku) and `InventoryTransaction` (append-only ledger).
- **Posting**: Any document with `stock: { direction, movementType, atStatus }` triggers `postStockMovement()` when reaching that status. Reversal is handled automatically on cancellation.
- **Negative Stock Prevention**: Configurable or strictly blocked if stock would fall below zero.

#### E. Double-Entry Accounting Engine
- **Files**: `src/lib/accounting/posting.ts`, `src/lib/accounting/chartOfAccounts.ts`, `src/lib/accounting/voucherService.ts`.
- **Models**: `Account` (COA tree with `systemRole`), `Voucher` (Journal entries with debit/credit balance).
- **Automated Posting**: Invoices, receipts, payments, and credit/debit notes automatically generate balanced vouchers in the General Ledger. Debits must equal credits down to the paise.
- **Reports**: General Ledger, Trial Balance, Profit & Loss.

#### F. Point of Sale (POS) Subsystem
- **Files**: `src/lib/pos/service.ts`, `src/models/pos.ts`, `src/app/(app)/pos/register/page.tsx`.
- **Capabilities**: Register shifts (open/close with cash counts), fast counter checkout, barcode scanning, line discounts, coupons & memberships, split payments (Cash, Card, UPI), POS credit notes/refunds, "Today's Bills" modal, and thermal/A4 receipt printing.

#### G. Document Numbering Engine
- **Files**: `src/lib/services/numberingService.ts`, `src/lib/services/documentPrefixService.ts`.
- **Sequence Generation**: Atomic counter generation using MongoDB `$inc` on `MasterCounter` and `DocumentSequence`, supporting custom prefixes and financial year formatting (e.g. `INV-2026-2027-000001`).

#### H. Products & Subscriptions (ERP / HRMS)
- **Files**: `src/lib/products.ts`, `src/lib/services/provisioningService.ts`, `src/app/api/superadmin/companies/**`.
- A `Business` carries `products` (`["ERP"]`, `["HRMS"]` or both; missing = ERP), `plan`, `maxEmployees` and `subscriptionEndsAt`. The super admin portal (`/superadmin/companies/new`) creates and sells workspaces; public sign-up is ERP only.
- Products travel in the access token (`ctx.products`). `requirePermission()` refuses a permission whose module belongs to a product the workspace lacks, even for the Owner's `*`. **Any permission module starting with `hr-` is HRMS; `users`, `roles`, `audit-logs`, `settings`, `storage` are core; everything else is ERP.** Screens follow the same rule by path (`/hr`, `/hr/...`, `/hr-...` are HRMS).
- Login and token refresh refuse suspended workspaces and lapsed subscriptions.

#### H2. Platform console (super admin, `/superadmin`)
- **Files**: `src/models/platform.ts`, `src/lib/platform/*`, `src/app/api/superadmin/**`, screens `src/app/superadmin/**` (shell + shared UI in `_components/`, styles scoped to `.pa` in `console.css`). Plan and phases: `docs/superadmin-platform.md`.
- **Separate from workspace auth**: console tokens are signed with `platformSigningSecret()` (`SA_JWT_SECRET`, else an HMAC of the workspace secret), audience `nexora-platform`, and carry a session id that `resolveSession()` checks against `PlatformSession` on every request (idle timeout, max hours, IP allowlist, revocation). A workspace token never verifies as a console token or the other way round. Console APIs never call `getAuthContext`, and never read a customer's business records (invoices, stock, payroll, attendance).
- **Every route** calls `requirePlatform(req, "<permission>")` (`auth.ts`); permissions are `PLATFORM_PERMISSIONS` in `permissions.ts` (`orgs.*`, `admins.*`, `roles.manage` owner-only, `security.*`, `audit.*`, `overview.view`). Roles: `PlatformRole` (six system roles seeded by `ensureSystemRoles`, plus custom). The server's `SUPERADMIN_EMAIL` is the Platform Owner (`ensureOwnerRecord`); it signs in with the server password until it sets its own; nobody else can disable, edit or demote it, and only holders of `*` manage `*` roles.
- **Sign-in protection**: lockout per admin (`maxFailedAttempts` / `lockoutMinutes`), route rate limit, `PlatformLoginEvent` history with a suspicious flag (new IP), TOTP MFA (`totp.ts`, secret AES-256-GCM encrypted by `crypto.ts`, hashed one-time recovery codes, replayed codes refused); the policy (`settings.ts`) can require MFA for all.
- **Audit**: `recordPlatformAudit()` for every change (before/after); `PlatformAuditLog` refuses updates and deletes in its model hooks. Org changes also write the tenant `AuditLog` (`superadmin` actor) as before.
- **Organizations** (`orgs.ts`): the `Business` fields (`products`, `plan`, `maxEmployees`, `subscriptionEndsAt`, `status`) stay the enforcement source of truth; `updateOrganization()` changes them in a transaction (HRMS turned on seeds HR defaults; a suspension needs a reason). Console-only data (tags, account manager, notes) lives in `PlatformOrgProfile` / `PlatformOrgNote`.
- **Owner locked out**: `node scripts/superadmin-reset.mjs` (server password back, MFA / lockout / sessions / allowlist cleared, audited).
- Tests: `test/platformConsole.integration.test.ts`, `test/platformConsole.unit.test.ts`.

#### I. HRMS
- **Files**: `src/models/hr.ts`, `src/lib/hr/*`, `src/app/api/hr/**`, `src/app/(app)/hr/**`, masters in `src/lib/resources/hrRegistry.ts` + `ui/hrRegistry.ts`.
- **Masters on the generic framework** (`/hr-employees`, `/hr-departments`, `/hr-designations`, `/hr-grades`, `/hr-shifts`, `/hr-holidays`, `/hr-leave-types`, `/hr-leave-groups`, `/hr-announcements`, `/hr-assets`, `/hr-job-openings`, `/hr-candidates`, `/hr-appraisals`). The employee limit is enforced by the resource `beforeCreate` hook (single create and Excel import).
- **Attendance** (`attendance.ts`): one row per employee per day (UTC-midnight dates, see `calendar.ts`). `summarizeMonth()` is the single source of loss-of-pay days for the register and payroll; unmarked working days count as present. Payroll approval (`approveRun`) re-summarizes the month, refuses stale payslips (`PAYROLL_STALE`), and refuses unmarked days (`UNMARKED_ATTENDANCE`) unless called with `payUnmarkedAsPresent`; the count is stored as `PayrollRun.unmarkedDaysPaid`.
- **Holiday calendars** (`holidayCalendars.ts`, master `hr-holiday-calendars`): a `Holiday` on no calendar applies to everyone; one with `calendarId` applies to employees whose `Employee.holidayCalendarId` is that calendar, or (for employees with none) to the `isDefault` calendar. `loadCalendar()` loads every calendar's holidays and `shiftFor(cal, shiftId, holidayCalendarId)` returns the employee's day rules with their holidays, so always pass the employee's `holidayCalendarId` when classifying their days. Bulk assignment: `/hr/holidays/assign`.
- **Shift Rotation** (`ShiftRotation` model, master `hr-shift-rotations` with Excel import, `shiftRotation.ts`, permission `hr-shift-rotations.*`, approval action `hr-shift-rotation`): an employee works shift 1–4 in turn (blank slots skipped), changing every `rotateEveryDays` from `fromDate` until `toDate` (null = open-ended). `loadCalendar()` loads the rotations overlapping its range; `shiftFor(cal, shiftId, holidayCalendarId, employeeId)` attaches them and `ruleOn(rule, day)` gives the shift worked that day (the rotation starting latest wins, else the employee's own shift). `dayKind()` already uses it for weekly offs; anything working out times for a day (late marks, hours) must call `ruleOn` with that day. Contract labour does not rotate.
- **Day-wise Shift Roster** (`ShiftRosterDay` model, `shiftRoster.ts`, screen `/hr/shifts/roster`, API `/api/hr/shifts/roster`, permission `hr-shift-roster.view/edit`, approval action `hr-shift-roster`): one row per employee per day with `shiftId` (works that shift, even on its usual weekly off), `weeklyOff` (WO that day) or neither (usual shift), plus `workLocation`. It outranks rotations and the employee's own shift: `loadCalendar()` loads the days, `shiftFor(…, employeeId)` attaches them and `ruleOn()` returns the rostered shift with the weekday added to / taken out of `weeklyOffs`, so `dayKind()`, late marks, leave days and payroll follow it. A cell put back to usual with no location deletes the row. Days in an approved/paid payroll month are locked (`assertPayrollOpen`); a shift used on the roster can't be deleted. Contract labour has no roster.
- **Attendance import & month reset**: the Daily import is a list (one row per employee); the Monthly template is a **month grid**: one row per employee (`EmpCode | EmployeeName | AttMonth | AttYear | Day1 … Day31`, a status per day cell, grey blank cells past the month's end or outside the employee's time on the rolls; a day already saved keeps its In / Out and note, since the grid carries only a status). Uploads are read by `readAttendanceGrid()` (`attendanceImport.ts`, over `parseImportGrid()`): month from AttMonth/AttYear else the month imported, blank cells outside the employee's time on the rolls are skipped, an unknown employee is reported once; it also takes the older flat layout and the older **vertical** layout (one block per employee: `Employee Code | E001 | Employee Name | …`, a heading line `Date | Day | Status | In | Out | Worked | Late | Note`, then the days down the sheet). `W` = weekly off. `L` (or a leave type's code: CL, SL, LOP…) files a leave request per run of days of one type (`planLeave()` in the preview, `fileEnteredLeave()` in `leave.ts` on commit): `L` is loss of pay (the `LOP` type, else the first unpaid type), a code takes that type (paid leave is written as CL, SL…); it is approved on upload (and written to attendance) when the importer has `hr-leaves.approve-all`, no `hr-leave` scheme is active and it isn't their own leave (`approvesEnteredLeave()`), else left PENDING for the approvers; days already on leave are left as they are, and a weekly off / holiday, missing balance or payroll-locked month is a row error. Attendance Settings → Import & month rules: `importBlankAsAbsent` marks a day with no Status / In / Out as ABSENT (off: left as it is). A W / WO record on a calendar working day moves that week's weekly off (`movedWeeklyOffs()` in `calendar.ts`, Monday–Sunday weeks): the usual off becomes a working day in `summarizeMonth` and overtime. `weeklyOffUnpaidIfAbsentMonth`: someone absent / on unpaid leave on every working day (nothing present, on duty, paid leave or unmarked) gets the month's weekly offs as LOP (`MonthSummary.unpaidWeeklyOffs`); every `summarizeMonth` caller passes `monthRules(businessId)` (`attendancePolicy.ts`) so register, payroll (generate and approval) and F&F agree. **Reset month** (`resetMonthAttendance()` in `attendance.ts`, `POST /api/hr/attendance/reset` with `dryRun` to count, button on `/hr/attendance/employee`, permission `hr-attendance-monthly.reset`, approval action `hr-attendance-reset`) deletes a month's marked days for one employee, a department or everyone; approved-leave days stay, payroll-locked months and the backdating limit are refused, and the removed days go into the audit log's `oldValue`.
- **Attendance corrections** (`corrections.ts`): `AttendanceRequest` per employee per day (one pending at a time). Approval by HR (`hr-attendance.edit`) or the reporting manager writes the day with `source: "REQUEST"` in a transaction; full-day leave and payroll-locked months are always refused. Which days may be asked for is the workspace's regularization policy (settings section `attendance-regularization`, screen `/hr/attendance/regularization`, enforced by `assertRegularizationAllowed()` in `regularization.ts` on request and again on approval unless `skipPolicyOnApproval`). Requests carry a reason from the `hr-attendance-reasons` master (`reasonId` + `reasonName`); system reasons are seeded by `seedHrDefaults` or on first list.
- **Leave** (`leave.ts`): approving writes LEAVE rows to attendance in a transaction; balance = allocation (or the quota, pro-rated by `proratedQuota()` for joiners in that year) + carry-forward − approved days. The quota comes from the `LeaveGroup` of the employee's grade (`Employee.gradeId` → a live `GradeLeaveGroup` row, the master `/hr-grade-leave-groups` "Assign Leave Group to Grade", one per grade; `leaveGroups.ts` checks assignments and moves the legacy `HrGrade.leaveGroupId` into rows); a type left out of the group grants 0, and a grade without a group grants nothing (leave is credited only once a group is assigned; `LeaveType.annualQuota` is no longer used for balances). `carryForwardLeave()` writes next year's `LeaveAllocation.carriedForward` (with `allocated: null` = use the quota). Reporting managers (`Employee.reportingManagerId`) decide their direct reports' requests through `/api/hr/self/team/leaves` (`decideTeamLeave`); `LeaveApplication.decidedAs` records `HR` or `MANAGER`. **Leave balance upload sheet** (`leaveBalanceUpload.ts`, screen `/hr/leaves/balances/upload`, permission `hr-leave-balance-upload.view/edit`): the template has every employee on the rolls with `<code> Granted` / `<code> Carried` per active leave type, prefilled with the year's figures; the upload (`commit=false` checks, `true` saves) writes only figures that differ from the current balance (a blank cell or an unchanged grant keeps `allocated: null`, so the group quota still applies) and goes through the `hr-leave-balance` approval scheme as one request (`saveLeaveBalances`). The same sheet opens as the Import dialog on Leave Balances (`components/hr/LeaveBalanceImport.tsx`, shared with the upload screen).
- **Leave calendar** (`leaveCalendar.ts`, shared types in `leaveCalendarView.ts`): approved and pending leave per employee per day, on their own working days. `leaveCalendarMonth()` feeds the HR dashboard card (`/api/hr/dashboard/leave-calendar`, `hr-dashboard.view`), `leaveCalendarReport()` the `leave-calendar` report, which has its own grid screen (`/hr/reports/leave-calendar`) instead of the generic report table.
- **Overtime & OT days** (`overtime.ts`, screen `/hr/payroll/overtime`, permission `hr-overtime.view/process`): an employee with `otApplicable` has an OT setting (`hr-ot-settings`: rate, minimum, weekly off / holiday as OT), `otApplicableAs` (`OVERTIME` paid with salary / `LEAVE` comp-off) and optionally an **OT Day Matrix** (`hr-ot-matrices`, `OtDayMatrix`: slabs `minHours → otDays` per day, highest reached, plus `leaveTypeId` to credit; required for LEAVE). `monthOvertime()` is the one reading shared by Overtime Calculation and the attendance register (columns OT days pay / leave). OVERTIME with a matrix pays OT days × (gross ÷ days in month) × rate, without one hours × hourly rate × rate (`postOvertime` → `OT` variable pay). LEAVE is never paid; `postOtLeave()` (`POST /api/hr/payroll/overtime/leave`) writes one `OtLeaveCredit` per employee and month (replacing), which `balancesFor()` adds to that leave type's year as `otCredit` (in `available`).
- **Payroll vouchers** (`payrollPosting.ts`): when the workspace has ERP and a chart of accounts, `approveRun` posts the accrual journal (`PAYROLL_RUN`), `markRunPaid` the payment (`PAYROLL_PAYMENT`), and `cancelRun` reverses the accrual, all in the payroll transaction. Accounts are found by the payroll system roles (`SALARY_EXPENSE`, `PF_PAYABLE`, `SALARY_PAYABLE`, …) that `ensureChartOfAccounts` seeds or assigns. Existence is checked before posting because a duplicate-key insert aborts the surrounding transaction.
- **Gratuity & F&F** (`fnf.ts`): `gratuityFor()` (pure; `GRATUITY_RULES` constants), `gratuityReport()`; `FnfSettlement` DRAFT → APPROVED → PAID computed by `calculate()` from attendance (`summarizeMonth` with the exit date), `salaryForMonth`, `computePayslip`, leave balances, pending arrears, notice and loans. Approval re-calculates and refuses changed figures (`FNF_STALE`), then recovers loans (`repayments.fnfSettlementId`), settles arrears and sets the employee's exit. `payrollEmployees()` excludes employees with an approved settlement from `salaryFrom` on.
- **Arrears** (`arrears.ts`): `PayrollArrear` (INCREMENT from a backdated revision via `recordChange`, DAY, DA), PENDING → INCLUDED on approval (`Payslip.arrearIds`) → PENDING again on rollback. Pending arrears join the variable lines and `variableKey`, so approval spots changes. A revision may reach into approved months only as an earnings-only increase.
- **Variable pay & holds** (`variables.ts`, `holds.ts`): `PayComponent` master (`hr-pay-components`, on the `hr-payroll` permissions), `PayrollVariable` per employee/month/component and `PayrollHold` per employee/month. `payrollEmployees()` (on the rolls minus holds) feeds both payslip generation and the approval check; `computePayslip` takes `variables`; `Payslip.variableKey` lets approval spot variable pay changed after the draft.
- **Salary slip PDFs** (`payslipPdf.ts`): pdf-lib A4 pages from the stored payslip (`renderPayslipsPdf`), money grouped from the decimal string (`inr`); served by `/api/hr/payslips/:id/pdf`, `/api/hr/self/payslips/:id/pdf` and `/api/hr/payroll/:id/pdf`. The company logo (Settings → Workspace, `src/lib/business/logo.ts`: PNG/JPEG ≤ 1 MB in `Business.logoData`, `select: false`; served by `/api/business/logo`, whose `?v=` in `Business.logoUrl` changes per upload) is passed in as `opts.logo` and shown by `PayslipView`.
- **Payroll** (`payrollMath.ts` pure, `payroll.ts` workflow): DRAFT → APPROVED (locks the month's attendance/leave, records loan instalments, marks claims reimbursed) → PAID. Cancelling an approved run reverses those; a draft is deleted. PF 12% of basic capped at ₹15,000, ESI 0.75%/3.25% when gross ≤ ₹21,000, fixed PT and TDS per employee.
- **Employment history** (`history.ts`): `EmploymentChange` rows hold the full tracked state (placement + salary structure) from an effective date; the state on a day is the latest change on or before it. `recordChange`/`deleteChange` carry values into later changes that didn't set the same field and sync the Employee record to today; `applyDueChanges` applies future-dated changes (called from the dashboard, profile and payroll); the employee form's `afterWrite` hook logs edits as corrections. Payroll reads `salaryForMonth()` (day-weighted) and stores it in `Payslip.structure`.
- **Attendance incentive** (`incentive.ts`, master `hr-incentive-matrices` on the `hr-payroll` permissions, screen `/hr/payroll/incentive`, reports `yearly-attendance` and `attendance-incentive`): `yearAttendance()` runs `summarizeMonth` over a whole year (working days = days employed − weekly offs − holidays). The matrix's highest slab reached (days present, or % of days employed) gives incentive days × (monthly gross or basic ÷ divisor). `postIncentive()` writes them as `PayrollVariable` rows under the `ATT_INC` component for the payout month (default the January after the year), replacing earlier ones; refused once that payroll is approved.
- **Advance & claim** (`money.ts`, screens `/hr/loans/requests`, `/hr/claims`, `/hr/loans`, `/hr/claims/settlement`, self-service `/hr/me/advances`): an `EmployeeLoan` can start as `REQUESTED` (employee or HR) and is issued only by `decideAdvance` (→ `ACTIVE`, HR may change amount/instalment/start) or `REJECTED`; payroll and F&F only see `ACTIVE`. Approved claims are paid with payroll (`settlementMode: PAYROLL`, set at approval, cleared on rollback), directly by `settleClaims` (CASH/BANK/CHEQUE), or set off against an advance by `adjustClaimsAgainstAdvance` (one transaction: claims `REIMBURSED` with `ADVANCE`, loan repayment with `claimIds`). Both refuse items already in a DRAFT payroll (`IN_DRAFT_PAYROLL`) so nothing is paid or recovered twice.
- **Contract labour** (`src/models/contractLabour.ts`, `src/lib/hr/contractLabour.ts`, screens under `/hr/contract-labour/**`): masters `hr-contractors` (employee-like profile plus contract, licence and wage/overtime terms; `parentContractorId` makes a sub-contractor, loops refused by `assertContractorParent`) and `hr-contract-workers` (`contractorIds` = every contractor the worker works for, picked with the `multiReference` checkbox field; both bulk-importable, contractors matched by code or name, several per cell). `ContractAttendance` is one row per worker per day booked to one of their contractors; overtime = worked beyond the shift's length from start to end time (`shiftLengthMinutes`; worker's shift, else contractor's, else default), calculated from In / Out; only a P / HD day imported without In / Out takes the Overtime column as typed (`overtimeManual: true`). Shifts are assigned in bulk on `/hr/shifts/assign/employees` and `/hr/shifts/assign/contractors` (`shiftAssign.ts`). `overtimeReport()` pays wages = day wage × payable days and OT = hours × `overtimeHourlyRate()` (worker's rate, else contractor's FIXED rate, else day wage ÷ shift hours × multiplier), all in `decimal.js`. **By the month** (`labourMonth.ts`): `/hr/contract-labour/attendance/monthly` marks one worker's whole month (`saveLabourMonth`, same `labourDayOp` write as the daily sheet) and `/hr/contract-labour/attendance/register` is the muster roll (`labourRegister`, Excel export). Unlike employees, an unmarked day is **not** paid, so `summarizeLabourMonth()` counts payable days from recorded days only and its totals agree with `overtimeReport()`; filtered by contractor, days booked to another one show as `OC` and are not counted. The month's approval document is `hr-labour-attendance-monthly`, falling back to the `hr-labour-attendance` scheme. Both sheets have an Excel/CSV **Import** (`labourAttendanceImport.ts`, `/api/hr/contract-labour/attendance/import/*`, `components/hr/LabourAttendanceImportButton.tsx`) in the same format as the employee attendance import plus a Contractor Code column; the preview dry-runs `saveLabourSheet` / `saveLabourMonth` (`{ dryRun: true }`), and the template never suggests P for an unmarked working day (unmarked = unpaid). Permissions: `hr-contractors.*`, `hr-contract-workers.*`, `hr-contract-attendance.view/edit`, `hr-contract-attendance-monthly.view/edit`, `hr-contract-attendance-register.view`.
- **Labour incentive** (`labourIncentive.ts`, master `hr-labour-incentive-matrices`, screen `/hr/contract-labour/incentive`, permission `hr-labour-incentive.view/process`, approval action `hr-labour-incentive`): `LabourIncentiveMatrix` slabs (days or % → incentive days) over a month, calendar or financial year, counted per worker per contractor; `payoutMonth` 0 = same month, 13 = next month, 1–12 = that month, overridable when adding. `postLabourIncentive()` writes `LabourIncentive` rows (one per matrix, period, worker and contractor, so re-adding replaces or moves them) that `overtimeReport()` includes in the pay month's wages.
- **Labour payroll** (`labourPayroll.ts`, books in `labourPosting.ts`, locks in `labourLocks.ts`, wage sheet in `labourWagesPdf.ts`, screens `/hr/contract-labour/payroll` and `/[id]`, permission `hr-labour-payroll.view/process/approve`): `LabourPayrollRun` (one live run per contractor per month) with a `LabourWageSlip` per worker: `overtimeReport()`'s wages + overtime + incentive, less a typed-in deduction that survives recalculation. DRAFT → APPROVED → PAID. `generateLabourPayroll()` drafts missing contractors and recalculates out-of-date drafts; `approveLabourRun()` refuses a draft that no longer matches (`LABOUR_PAYROLL_STALE`). Approved and paid runs lock that contractor's attendance (`assertLabourDaysOpen()`, called by both labour attendance writers) and incentive for the month. `incentiveNotInWages()` finds incentive that a matrix pays in the month but is not in the wages. **Contractor salary structure** (`Contractor.salaryStructureId`, set on the contractor form, the Excel import, or in bulk on `/hr/contract-labour/salary-structure` via `contractorStructures.ts`, permission `hr-contractor-salary-structure.view/edit`, approval action `hr-contractor-salary-structure`): the draft splits each worker's day wages (not overtime or incentive) into the structure's heads with `splitSalary` (`labourHeads.ts`) into `LabourWageSlip.heads`, shown as columns on the run screen and wage sheet PDF; the heads add up to the wages, so totals and vouchers don't change. A worker whose wages the structure can't split (fixed heads above the wages) stays unsplit and is named in `LabourPayrollRun.headsProblem`. The run snapshots the structure (`salaryStructureId` + `salaryStructure.updatedAt`); a different or edited structure marks the draft `structureChanged` and approval refuses it (`LABOUR_PAYROLL_STALE`) until recalculated. Vouchers: `LABOUR_PAYROLL` (Dr `LABOUR_EXPENSE`, Cr `LABOUR_PAYABLE` / `SALARY_RECOVERIES`) and `LABOUR_PAYROLL_PAYMENT`. Approval documents: `hr-labour-payroll` (record), `hr-labour-payroll-pay` and `hr-labour-payroll-rollback` (actions).
- **PF return, breakdown and factory forms**: `ecr.ts` (`pfEcr()` feeds the `pf-statement` report, `pfEcrFile()` the `#~#` text file; contributions are the payslip's, EPS/EDLI wages use `statutoryPfCeiling()`, which is ₹15,000 → ₹25,000 from 17 September 2026 and day-weighted in that month; a new ceiling is one row in `PF_CEILINGS`. The payroll ceiling stays the workspace's own PF Settings). `salaryBreakdown.ts` groups payslips by department or `Payslip.employee.salaryStructure`. `statutoryForms.ts` builds `form-10`, `form-12`, `form-15` and `form-16-leave-book` (Delhi / Punjab numbering; the income-tax certificate is the separate `form-16`). Reports return `HrReportPayload` (`issues`, `ecr`, `people` besides the table; rows with `_bold` are subtotals); a report key with a `PAYROLL_HELP` topic shows its help panel.
- **Custom Report Builder** (`src/lib/hr/customReports/*`, model `CustomReport`, APIs `/api/hr/custom-reports/**`, screens `/hr/reports/custom` (saved reports), `/new` and `/[id]` (8-step builder, `components/hr/customReports/*`), permission `hr-custom-reports.view/create/edit/delete`): every field is a `FieldSpec` in `fields.ts` read from a **source** (employee, attendance month, payslip, a leave application…) at one of three levels: base, month or record. A report's rows are at the finest level it uses (`grainFor`: employee → employee × month → one record list), so combining modules never duplicates rows; two record lists in one report are refused (`GRAIN_CONFLICT`). A module (UI group of fields) carries `permissions` (any of); `readableFields()` re-checks them on every run, shared reports included, so payroll columns vanish for users without payroll rights, and branch-restricted users only see their branches' people. Figures come from the existing helpers (`summarizeMonth`, `monthPenalties`, `balancesFor`, `overtimeReport`, `structureGross`, the stored payslip), never recalculated; money is `decimal.js` strings. Filters made only of master fields are applied while loading (`pushdown`). A new field = one `f(...)` in `fields.ts` on an existing source and its key in a module's `fields`; a new module needs its read permissions. Saved reports are private or shared, names unique per author, soft-deleted. Tests: `test/customReports.unit.test.ts`, `test/customReports.integration.test.ts`.
- **HR Settings & payroll setup** (`/hr/settings` hub, `payrollSettings.ts`, `salaryStructureMath.ts` pure, `payrollHelp.ts`, `payrollDemo.ts`): settings sections `hr-payroll-settings` (salary amount MONTHLY/ANNUAL, restrict on missing PF account / pending leave, bank name on payslip, employee mandatory fields and PF/ESI/PT defaults; accordion via `SettingsSection.groups`), `hr-pf-settings`, `hr-esic-settings`, and masters `hr-salary-structures` (lines: head × % of gross / % of basic / fixed / one BALANCE; the lines move up / down (`reorderable` lines field) and their order is the order of the earnings on the employee's salary sheet and on payslips, via `orderHeads()` and `computePayslip`'s `structure.headOrder`) and `hr-pt-slabs` (active slabs replace each employee's fixed PT). **Salary heads** (`hr-salary-heads`, `SalaryHead`, `salaryHeads.ts`): besides the five built-in heads (BASIC/HRA/CONV/SPECIAL/OTHER, each an Employee field), the workspace adds its own (DA, Medical…) by `code`; a structure line's `component` is a built-in code or an added head's code, and the amounts live in `Employee.extraHeads` / `EmploymentChange.values.extraHeads` / `Payslip.structure.extraHeads` as `[{ code, amount }]` (tidied by `normalizeExtraHeads`, compared by `extraHeadsKey`). Payroll pays them prorated (`pfApplicable` heads join PF wages with basic, `esiApplicable: false` keeps them out of ESI); history tracks them as one field (`extraHeads`), so revisions, mid-month weighting and increment arrears cover them. Any monthly gross is `structureGross()`. A code in use can't change and a head in use can't be deleted. The built-in five are editable too (name on payslips, in PF / ESI wages): settings section `hr-built-in-heads` (screen `/hr/settings/salary-heads`, Edit on their rows in the Salary Heads list via `ResourceUi.fixedRowsSource`), read by `statutoryRules()` into `rules.heads`, so `computePayslip` labels and PF / ESI wages follow it; defaults (basic alone in PF, all in ESI) are the old behaviour. `statutoryRules()` feeds `computePayslip({ rules, month })` in payroll and F&F; defaults equal the old constants. The employee's `salaryStructureId` + `salaryAmount` (both required, with mobile, department, designation and grade) are split into the five heads by the resource hook `prepareWrite`, and live on the form by the same maths (`salaryForm.ts`, `ResourceUi.salarySplit`). An edit that changes neither structure, amount nor heads keeps the stored heads, so a revision from the History tab is not undone. `help` on a settings section or `ResourceUi` (or `<PageHeader help="key">` on a bespoke screen) shows a ? next to the title that opens the "How this works" drawer (`components/help/HelpButton.tsx`, topics in `payrollHelp.ts`). Daily-wage workers stay in Contract Labour.
- **Help, guided flows & product tours** (`src/lib/hr/helpFlows.ts`, `src/lib/tour/*`, `components/help/*`): a flow (`HELP_FLOWS`: payroll setup, monthly payroll, TDS, gratuity) is its screens in order; a step's `key` is the help topic its screen passes to `PageHeader`, which is how the drawer shows "step 2 of 5". Flows are listed on `/hr/settings#flows` and each plays as a driver.js tour (`TourProvider.startFlowTour`) that opens every screen it may (`canOpen`: product + route permission) and points at `[data-tour="page-header"]` or a form field (`[data-field="name"]`); `external` steps (a portal, a journal) stay in the tour even without the screen. The app tour (`steps.ts`, shell anchors `data-tour="…"`) runs from the account menu and once per user per browser on the home screen. Adding a screen to a flow = a step in `HELP_FLOWS` + `help="<key>"` on its `PageHeader` (+ a `PAYROLL_HELP` topic for the drawer text).
- **Approval schemes** (`src/lib/approvals/*`, `src/models/approval.ts`, screens `/approvals/schemes` (designer), `/approvals/queue` (Approval Management), `/approvals/groups`): one scheme per document in `catalog.ts` (grouped by `group` › `module`), up to 3 stages, each **Reporting Manager / Department Head** (`HrDepartment.headEmployeeId` of the employee's department) **/ Specific User / User Group / Designated Role** (anyone holding `roleId`; routed through `currentRoleId`), optional "only if amount exceeds". Two kinds of document share one engine:
  - **record** (`kind: "record"`): the module's record waits in its own pending state and the module calls `approvalGate()` before approving/rejecting — the 11 sales & purchase documents (gate in `transitionDocument`), leave, claims (Travel / Medical claims use their own scheme when active, else the general claim scheme: `fallback` + `governingDocument()`), advance request, attendance correction, payroll run, F&F.
  - **action** (`kind: "action"`, maker–checker): operations that would write at once call `holdForApproval()` (or `holdUnderFirstActive()` for operations under several documents, e.g. an employment change → salary revision / promotion / transfer / department / designation / information modification) **after their own checks**; with an active scheme the validated input is stored in `ApprovalRequest.payload` and the module returns a `HeldResult` (`pendingApproval`, `requestNo`, `approvalMessage`; routes answer 202 via `okOrHeld()`). The last approval runs the operation once (`decideHeldAction`, `executingAt` claim) through `ACTION_EXECUTORS` in `executors.ts`, which call the module function with `{ approved: true }` so it re-checks against current data and is not held again; a stale change (`APPROVAL_STALE`, `PAYROLL_LOCKED`, not found) closes the request. Master writes go through `holdResourceWrite()` in the resource handler cores (`createResourceRecord` / `updateResourceRecord` / `deleteResourceRecord`, mapping in `resourceApprovals.ts`; updates refuse to apply over a later edit via `baseUpdatedAt`) and Excel import (whole file as one request); settings sections through `saveSettingsSection()` (`settingsApprovals.ts`). One open held change per `targetKey` (`APPROVAL_ALREADY_PENDING`). Adding an action document = catalog entry + `holdForApproval()` in the module function (with an `opts: ApprovedRun` parameter) + an executor + `okOrHeld()` in the route + `notifyHeld()` on the screen.
  - Statuses: `PENDING` (shown as Pending approval / Partially approved by `displayStatus()`), `APPROVED`, `REJECTED`, `SENT_BACK` (actions and ERP documents; the requester resubmits as a new round from stage 1 or withdraws), `CANCELLED`. Every request has `requestNo` (APR-…), `departmentName`, `details` (what the approver signs off), `comments` (`addComment`) and in-app notices (`Notification`, bell `ApprovalInbox`). Rules: nobody approves their own request (owner may, stored as `override`); every record passes a `fingerprint` and a change after submission restarts from stage 1; a stage nobody can act on goes to the owner (`escalatedReason`), only amount limits skip a stage; `optimisticConcurrency` refuses a second simultaneous decision (`APPROVAL_CONFLICT`). Lists: `approvalQueue` scopes `mine` / `approved` / `rejected` / `history` / `raised` / `all` (needs `approvals.view`), `approvalCounts`, `requestDetail`. Tests: `test/approvals.integration.test.ts`, `test/approvalActions.integration.test.ts`.
- **HR letters** (`src/models/letters.ts`, `src/lib/hr/letters.ts`, pure `letterFields.ts` + `letterHtml.ts`, screens `/hr-letter-templates`, `/hr/letters/generate`, `/hr/letters`, `/hr/letters/print`, permissions `hr-letter-templates.*`, `hr-letter-generation.view/generate`, `hr-letters.view/cancel`): a `LetterTemplate` master (code, name, `letterType`, `body` HTML) is designed in the generic form's `richText` field (`components/resource/RichTextEditor.tsx`), whose "Emp / Other Details" picker inserts `{{Field}}` placeholders from `LETTER_FIELD_GROUPS`; its header / stamp / footer / signature images are `image` fields (`kind: "picture"`) stored in `LetterTemplateImage` (`/api/hr/letter-templates/:id/images/:slot`). The body is cleaned by `sanitizeLetterHtml()` on every save (formatting only: no scripts, handlers, images or `url()`), so it can be rendered as HTML. `LETTER_TYPE_RULES` says who a kind of letter is for (working or leaving people) and which date Letter Generation's From / To reads (joining, confirmation, probation end, exit, or for increment / promotion / transfer the `EmploymentChange` effective date). `issueLetters()` numbers the letters from one series (`LTR-000001`, `MasterCounter` `HR_LETTER`) in a transaction and stores each `IssuedLetter` with its filled-in `html` (`fillLetter()` escapes every text value; images and the salary table are built by the server), so reprints never change; letters are cancelled, never edited or deleted. A new field = one entry in `LETTER_FIELD_GROUPS` + its value in `letterValues()`. Tests: `test/letters.unit.test.ts`, `test/letters.integration.test.ts`.
- **Geofencing** (`src/models/geofence.ts`, `src/lib/geofence/*`, APIs `/api/hr/geofences/**` and `/api/hr/self/geofence/**`, screens under `/hr/geofencing`, components `components/geofence/*`, permissions `hr-geofence-dashboard.view`, `hr-geofences.*` (assigning = edit), `hr-geofence-monitor.view` (live positions: its own right), `hr-geofence-events.view`, `hr-geofence-reports.view`, `hr-geofence-settings.view/edit`, self `hr-self-geofence.view`): a `Geofence` is a CIRCLE (centre + `radius` m) or POLYGON (corners, centroid as `latitude/longitude`, `bbox`), WORKPLACE or RESTRICTED, with optional working hours (`schedule`, read in the workspace zone by `schedule.ts`) and alert settings (`notify`); `GeofenceAssignment` links employees. The app sends only **readings** (`POST /api/hr/self/geofence/sync`), never events: `cleanBatch()` (`tracking.ts`) corrects times by the phone clock offset (`sentAt`), refuses future / older than `maxOfflineHours` / mocked / impossible-speed readings and sorts them; `run()` (`detector.ts`, pure) applies them per geofence to the stored `GeofencePresence` (hysteresis: inside = on/within the line, outside = `exitBufferMeters` beyond it, `confirmReadings` in a row unless certain allowing for accuracy, readings worse than `maxAccuracyMeters` or older than the last applied are ignored) inside a transaction, and the confirmed transitions become `GeofenceEvent` rows dated at the first confirming reading, unique per `idempotencyKey` (employee:geofence:type:reading). Geometry is `geo.ts` (haversine for circles, ray casting + edge distance on a local projection for polygons); the app carries the same formulas (`Nexora/lib/features/geofence/domain`) only for its own display. `LocationPing` is the trail (TTL `expiresAt`, `historyRetentionDays`, 0 = none), `EmployeeLocation` the live position + phone status. Alerts are in-app `Notification` rows (`kind: GEOFENCE_ALERT`, `alerts.ts`), once per event / stretch outside (`outsideAlertedAt`) / silence (`silentAlertedAt`); `sweepAlerts()` runs from `POST /api/hr/geofences/sweep` (cron header `x-cron-secret`) and at most once a minute when the dashboard or live map is open. Reports (`reports.ts`) pair ENTRY → EXIT per person and geofence (`pairVisits`); unpaired events add no time. Deactivating or deleting a geofence clears its presence; deleting keeps its events. Maps are Leaflet over OpenStreetMap (`components/geofence/GeoMap.tsx`, tiles from `NEXT_PUBLIC_MAP_TILE_URL`), place search goes through `/api/hr/geofences/geocode` (Nominatim, `GEOCODER_URL`). Tests: `test/geofence.unit.test.ts`, `test/geofence.integration.test.ts`.
- **Self-service**: `hr-self.view` (role "Employee (Self Service)") gives an employee their own attendance punch, leave, payslips and claims via `/api/hr/self/**`; the punch (`punch()` in `attendance.ts`) starts every date with a check-in even when yesterday's check-out was missed (`myAttendance().today.missedCheckOut`), unless Attendance Settings → Punching turns `punchResetOnDayChange` off: then a punch within `punchCloseWithinHours` of yesterday's open check-in checks out of that day (`today.openFrom`, night shifts); HR grants it from the employee profile.

---

## 4. Frontend Architecture & Design

### Directory & Component Hierarchy
```
src/app/(app)/
  ├── layout.tsx              → Wraps with AuthProvider, ShortcutProvider, ToastContainer
  ├── AppShell.tsx            → Sidebar, Topbar, Breadcrumbs, Quick-Create, Jump Menu
  ├── navigation.ts           → Single source of truth for sidebar, permissions, breadcrumbs
  ├── [resource]/             → Dynamic Catch-All routing for Masters, Documents & Payments:
  │     ├── page.tsx          → Resolves to ResourceListView | DocumentListView | PaymentListView
  │     ├── new/page.tsx      → Resolves to ResourceFormView | DocumentFormView | PaymentFormView
  │     ├── [id]/page.tsx     → Resolves to ResourceFormView | DocumentFormView | PaymentFormView (edit/view)
  │     └── [id]/print/page.tsx → Server-rendered A4 / A5 / Thermal print views
  ├── pos/                    → POS Register, Orders, Credit Notes, Shifts
  ├── dashboard/              → KPI widgets, charts, quick links
  ├── analysis/[module]/      → Deep narrative analytics per domain
  ├── reports/[report]/       → Report catalog, column selection, Excel export
  └── settings/               → Workspace, Financial Years, Print Formats, Module Settings
```

### Design System & UI Components
- **Global Tokens** (`src/app/globals.css`): CSS custom properties for surfaces, borders, text contrast, primary indigo, status badge colors, and 4/8px spacing rhythms.
- **Shared Primitives** (`src/components/ui/`):
  - `PageHeader`: Title, badges, back buttons, primary actions.
  - `SearchBox`, `Pagination`: Standardized pagination & query debounce.
  - `StatusBadge`: Consistent color and badge rendering for document & master states.
  - `Modal`, `ConfirmDialog`: Dialog containers with accessible focus management.
  - `Toast` (`useToast`): Stackable toast notifications for success/error feedback.
  - `States.tsx`: `SkeletonRows`, `SkeletonBlock`, `EmptyState`, `ErrorState`.
  - `AccessDenied`: Rendered when user lacks module permissions.
- **Table Components** (`src/components/table/`):
  - `ColumnPicker`: Server-backed and client-controlled visible columns.
  - `RowActions`: Contextual menu for View, Edit, Print, Copy, Cancel, Delete.
  - `BulkActionBar`: Bulk status change or delete operations.
  - `ExportButton`: Handles `.xlsx` and `.csv` downloads.
  - `ImportDialog`: Multi-step upload, column mapping preview, error reporting, and commit.
  - `TableView`: column filters and column choice for hand-written tables. `useTableView(id, columns, rows)` when every row is loaded (render `view.rows`); `useServerTableView(id, columns, onChange)` for paged lists, whose `view.params` (`f.<column>`) go to the API, where the list calls `addColumnFilters()` (`src/lib/table/serverFilters.ts`) with the columns it allows. List every `<th>` in order (columns are hidden by position). Filter syntax is in `src/lib/table/filters.ts` (`>100`, `10-20`, `=X`, `from..to`). HR reports use `src/lib/hr/reportView.ts`, so Excel/CSV follow the screen's filters and columns.
- **Keyboard** (`src/lib/shortcuts/`): a screen offers actions with `useShortcutScope({ onNew, onSave, onSearch, onRefresh, … })`. Ctrl+S runs the open dialog's save button, else `onSave`, else the page's `button[data-save]`: a screen with a save button needs one of the two. Dialogs that approve, pay or close something take `saveKey={false}` on `Modal` so the key can't confirm them. Ctrl+F falls back to the page's `SearchBox`. Browsers keep Ctrl+N, so Alt+N is "new".
- **Print Engine** (`src/components/print/`, `src/lib/printFormats/`):
  - Dynamic layouts (Modern, Classic, Minimal, Compact Thermal).
  - Print preview with automatic browser print triggering.
- **Loader**: `components/ui/TopLoader.tsx` (mounted in `(app)/layout.tsx`) shows only a thin bar across the top while requests run or a link opens another page (the screen is never veiled; it shows its own skeletons). The centred NEXORA loader is for screen holds only (`holdScreenLoader` / `HoldBrandLoader`: the workspace loading in `AppShell`, the next screen's code in `(app)/loading.tsx`) and appears after 200 ms, so quick page changes don't flash it. `apiFetch` counts itself (`src/lib/api/activity.ts`); a plain `fetch` for a download or upload wraps its whole run in `trackActivity()` / `beginActivity()`, and polling passes `apiFetch(url, init, { background: true })`.
- **Client API Layer** (`src/lib/api/client.ts`):
  - `apiFetch<T>(url, init, opts?)`: Single gateway for all frontend HTTP requests (`opts.background` keeps it off the loader).
  - Automatic single-flight token refresh on HTTP 401. If refresh fails, triggers `SESSION_EXPIRED_EVENT`.

---

## 5. Step-by-Step Task Completion Playbook

When assigned a task in this codebase, follow these standardized workflows to ensure flawless integration.

### Workflow A: Adding a New Master Entity
1. **Define Mongoose Schema**: Create model in `src/models/` or add to `src/models/catalogMasters.ts` / `setupMasters.ts`. Export it in `src/models/index.ts`. Ensure it includes `businessId`.
2. **Add Permissions**: Add keys (`<module>.view`, `<module>.create`, etc.) to `src/lib/auth/permissionCatalog.ts`.
3. **Configure Resource Definition**:
   - Add entry in `src/lib/resources/extendedRegistry.ts` (or `registry.ts`).
   - Define fields, Zod schema (`createSchema`, `updateSchema`), `autoCode`, `searchFields`, `filterFields`, `sortableFields`.
4. **Register UI Navigation**:
   - Add UI metadata in `src/lib/resources/ui/extendedRegistry.ts` (columns, form fields, layout). Plain data only: a function in a config breaks the screen (server → client props); name a calculated field from `ui/computed.ts` instead.
   - Add navigation item in `src/app/(app)/navigation.ts` under the appropriate `NavGroup`.
5. **Verify**: The dynamic routes `/[resource]`, `/[resource]/new`, and `/[resource]/[id]` automatically serve the new master with search, filter, export, import, and CRUD without creating any new `.tsx` files!

### Workflow B: Adding or Modifying a Document Type
1. **Schema & Model**: Create schema in `src/models/salesDocuments.ts`, `purchaseDocuments.ts`, or `stockDocuments.ts`.
2. **Define Workflow**: Add allowed state transitions in `src/lib/documents/workflows.ts`.
3. **Register Document**:
   - Add definition to `DOCUMENTS` in `src/lib/documents/registry.ts`.
   - Set `prefix`, `sequenceType`, `party` (Customer or Vendor), `convertsTo`, and `stock` movement triggers.
4. **Register Document UI**:
   - Add configuration to `DOCUMENT_UI` in `src/lib/documents/ui.ts`.
   - Define promoted header fields, tab layout (`buildFormLayout`), line columns, and print templates.
5. **Navigation**: Add route to `src/app/(app)/navigation.ts`.

### Workflow C: Creating a Custom API Endpoint
1. Create `src/app/api/<path>/route.ts`.
2. Wrap handlers in `withApiHandler(async (req, ctx) => { ... })`.
3. Authenticate and authorize:
   ```typescript
   const ctx = getAuthContext(req);
   requirePermission(ctx, "module.action");
   ```
4. Perform business logic in a dedicated service function inside `src/lib/services/` or `src/lib/<domain>/`.
5. If modifying multiple collections, start a Mongoose transaction:
   ```typescript
   const session = await mongoose.startSession();
   try {
     let result;
     await session.withTransaction(async () => {
       // All DB operations must pass { session }
     });
     return ok(result);
   } finally {
     await session.endSession();
   }
   ```
6. Return responses using `ok(data)` or `fail(message, statusCode, code)` from `src/lib/http/response.ts`.

### Workflow D: Creating a Bespoke Frontend Screen
1. Place the page in `src/app/(app)/<name>/page.tsx`.
2. Mark `"use client";` if interactive, or keep as Server Component if fetching initial data.
3. Use shared primitives: `PageHeader`, `SearchBox`, `Pagination`, `States` (`SkeletonRows`, `EmptyState`), `Toast`.
4. Fetch data using `apiFetch<T>("/api/...")`.
5. Wrap with permission check: if permission missing, render `<AccessDenied />`.
6. Add entry in `src/app/(app)/navigation.ts` with appropriate `keywords` and `createHref`.

---

## 6. Development Rules & Anti-Patterns ("Never Do This")

| Bad Practice (Will Break Production) | Correct Architecture Pattern |
|---|---|
| `const total = qty * rate;` | `const total = new Decimal(qty).times(rate).toDecimalPlaces(2);` |
| `Item.find({ name: "Shirt" })` | `Item.find({ businessId: ctx.businessId, name: "Shirt" })` or `tenantRepo.find(...)` |
| `doc.status = "COMPLETED"; await doc.save();` | Use `transitionDocument()` in `src/lib/documents/transitions.ts` to enforce state validation, stock movement, and audit log |
| `await Item.updateOne(...); await Stock.updateOne(...);` without session | Use `session.withTransaction(...)` whenever two or more collections are updated together |
| Deleting an invoice or receipt row from DB | Hard delete allowed only for DRAFTs without references. Posted documents must be CANCELLED with reversing vouchers and stock entries |
| Hardcoding `#4f46e5` or colors in CSS | Use CSS variables and theme tokens (`var(--primary)`, `var(--surface)`, `var(--text-primary)`) from `globals.css` |
| Using `window.alert()` or `window.confirm()` | Use `ConfirmDialog` and `useToast()` from `@/components/ui` |

---

## 7. Verification & Quality Checklist

Before considering any task complete:
- [ ] **Type Safety**: Run `npx tsc --noEmit` to verify zero TypeScript errors.
- [ ] **Linter**: Run `npm run lint` to ensure no ESLint warnings or errors.
- [ ] **Precision**: Verify no raw JS floating arithmetic was introduced for prices/taxes/quantities.
- [ ] **Multi-tenancy**: Verify all MongoDB operations enforce `businessId`.
- [ ] **Transactions**: Verify multi-collection updates run within a transactional `ClientSession`.
- [ ] **Audit Trail**: State transitions and key mutations call `recordAudit()`.
- [ ] **Navigation & Breadcrumbs**: Verify any new page resolves properly in `navigation.ts` and `findNavMatch()`.
- [ ] **Test Suite**: Run `npm test` / Vitest tests to ensure existing tests pass.

### CI/CD (`.github/workflows/deploy.yml`)
- **No CI checks**: typecheck, lint, tests and build are not run on GitHub; run `npm run typecheck`, `npm run lint` and `npm test` locally before pushing. PRs trigger nothing.
- **Every push to `main`** deploys over SSH (`git reset --hard origin/main`, `npm ci` only when `package-lock.json` changed), builds into `.next-build` (`NEXT_DIST_DIR`, see `next.config.ts`), runs pending `migrations/*.{js,mjs}` (`npm run migrate`: once each, in filename order, with the server's `.env*` loaded, recorded in `.migrations-applied`), then swaps `.next-build` → `.next` and `pm2 reload`s. A failed build or migration leaves the old build serving.
- **Repository secrets**: `SERVER_HOST`, `SERVER_USER`, `SERVER_SSH_KEY`, `SERVER_PORT` (default 22), `APP_PATH` (the server checkout), `PM2_APP_NAME` (default `nexora`).
- **Migrations** are for one-off data changes that must happen before new code runs; make them safe to re-run, since a failed one is retried on the next deploy. Lazy upgrades (like `roleUpgrade.ts`) need no migration.

