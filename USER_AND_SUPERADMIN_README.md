# Staffloom: user side and super admin side

Staffloom has two separate sides, with separate sign-ins:

| | Super admin side | User side |
|---|---|---|
| **Who** | The product owner (BondByte) | Each customer's people: owner, managers, staff, employees |
| **Where** | `/superadmin` on the web (not in the app) | The web app (`/dashboard`, `/hr/...`) and the Staffloom Android app |
| **Sees** | Every workspace (company) on the platform | Only their own workspace's data |
| **Signs in with** | The super admin email and password set on the server | Their own email and password |

The two never mix. A super admin login can't open a workspace's data, and a workspace user can't reach the super admin portal. If someone signs in to the app with super admin details, the app refuses and points them to the web.

---

## Super admin side

The super admin runs the platform. They create and sell workspaces, and keep them running.

### Sign-in

- Page: `/superadmin/login`.
- The **Platform Owner** account comes from server settings: `SUPERADMIN_EMAIL`, plus `SUPERADMIN_PASSWORD_HASH` (a bcrypt hash). `SA_JWT_SECRET` signs console sessions (without it, a key derived from the workspace secret is used, never the workspace key itself).
- In production, owner sign-in is switched off until these are set.
- In local development, with nothing set, `superadmin@nexora.in` / `Admin@12345` works.
- The owner keeps the server password until they set their own under **My account**.
- Other administrators are added under **Administrators**. They sign in with a temporary password and must choose their own first.
- Two-step verification: each administrator can turn it on under **My account**. They scan or type the key into an authenticator app and keep the 10 one-time recovery codes. The security policy can require it for everyone.
- Wrong passwords lock the account for a while (5 tries and 15 minutes by default; set under **Security → Policy**).
- Sessions end after a period of inactivity and after a maximum length. An administrator can sign out any session.
- Locked out of the owner account: run `node scripts/superadmin-reset.mjs` on the server. It puts back the server password and clears two-step verification, the lockout, sessions and the IP allowlist.

### Administrators and roles (`/superadmin/administrators`)

Each administrator has one role. These roles come built in:

- **Platform Owner**: everything. It can't be edited, disabled or removed by anyone else.
- **Super Admin**: everything except changing roles.
- **Finance Admin**, **Customer Support**, **Technical Operations** and **Read Only Analyst**: narrower rights.

The owner can make custom roles from the permission list. From an administrator's row you can:

- edit them;
- give them a temporary password;
- remove their two-step verification;
- unlock them;
- end their sessions;
- disable them.

Only someone with full access can manage a full-access administrator.

### Security (`/superadmin/security`)

- **Sign-in history**: every console sign-in, failure, lockout and two-step attempt. A sign-in from a new IP address is flagged.
- **Active sessions**: who is signed in, from where, and since when, with sign-out.
- **Policy**: inactivity timeout, maximum session length, the two-step requirement, the lockout rules and the IP allowlist (addresses or IPv4 ranges such as `203.0.113.0/24`). You can't save an allowlist that leaves out your own address.

### Audit log (`/superadmin/audit-logs`)

Every change made in the console is written here: who made it, when, from which IP, and what was before and after. Nobody can edit or delete an entry. You can search and filter the log and export it to CSV; each export is itself logged.

### Overview (`/superadmin/dashboard`)

All figures come from live data, for a period you choose (today, 7, 30 or 90 days, this year or custom dates):

- **Figures**: organizations by status, by product (ERP only, HRMS only, both), trials, expired and expiring subscriptions, users, employees, and new registrations against the previous period.
- **Charts**: registration trend, monthly active users (workspace sign-ins), plan mix and country mix. Each chart can also be shown as a table.
- **Lists**: recent registrations, upcoming renewals, pending verifications, recent console activity.
- **Health**: database status.

Each figure opens the matching filtered organization list. **Customize** hides or shows widgets.

### Organizations (`/superadmin/companies`)

The organization list is paged on the server. You can:

- search by name, owner, email or ID;
- filter by status, trial / expired / expiring, product, plan, country, and registration and renewal dates;
- sort the list;
- export it to CSV.

Ctrl/Cmd + K opens the command palette, which searches organizations, administrators and the audit log from anywhere in the console.

### Create a workspace (`/superadmin/companies/new`)

This is how HRMS is sold. Public sign-up gives ERP only.

1. Enter the company details: legal and trade name, owner name, email and phone, country, state, city and address, currency, time zone, and the month the financial year starts.
2. Choose the products: **ERP**, **HRMS** or both.
3. Set the plan (Trial, Starter, Growth or Enterprise), the employee limit (optional) and the subscription end date (optional).

The workspace is active at once, and the owner's login is ready to hand over. With HRMS, the HR starter setup is created too: shifts, leave types, departments, and the HR Manager and Employee (Self Service) roles.

### Manage a workspace (`/superadmin/companies/[id]`)

The page has tabs: Overview (owner, subscription, internal notes, tags, account manager), Business information, Products & subscription (with quick extensions, trials and the change history), Users, Usage & limits, Activity and Security (the workspace's sign-in failures and lockouts).


- **Business information**: the company's details.
- **Suspend / activate**: a suspended workspace can't sign in; nobody in it can use Staffloom until it is activated again. Suspending asks you to type the workspace name and give a reason. A workspace waiting for verification has **Verify and activate**, which also activates the owner's login.
- **Subscription**: you can change the products (add or remove ERP / HRMS), the plan, the employee limit and the end date.
  - Turning HRMS on creates the HR starter setup.
  - Changes reach signed-in users within 15 minutes, at their next token refresh.
  - When the end date passes, sign-in is refused.
  - The employee limit is enforced when HR adds employees, one by one or by Excel import.
- **Reset the owner's password**: for a customer who is locked out. The super admin sets a temporary password; the account is unlocked and signed out everywhere, and the owner must change the password at next sign-in.
- **Users**: everyone in the workspace, with their role group, status, last sign-in and date added. This list is view only: the super admin doesn't edit a customer's users.

### What the super admin does not do

The super admin does not enter or see a workspace's business data: invoices, stock, salaries, attendance and so on. Users, roles and day-to-day settings are managed by the workspace owner, not the super admin.

---

## User side

Everything inside one customer's workspace. Which products the workspace has (ERP, HRMS or both) decides what exists. Within that, each person's **role** decides what they can open. Every menu and sub-menu has its own permission, and every screen checks it on the server.

### Roles

| Role | Gets it | Can do |
|---|---|---|
| **Owner** | The person the workspace was created for (or who signed up) | Everything in the workspace's products, including users, roles and settings |
| **HR Manager** | Created with HRMS | The HR screens; adjust it in the role editor |
| **Employee (Self Service)** | Given to an employee when HR grants them portal access | Only their own data: My Workspace and the app's self-service screens |
| **Custom roles** | Made by the owner in the role editor (`/user-roles`) | Ticked menu by menu, sub-menu by sub-menu. A user can also be limited to certain branches and warehouses |

### Workspace administration (owner, or anyone granted it)

- **Users and roles**: add users, assign roles, limit users to branches / warehouses, and build roles in the role editor.
- **Settings**: business profile and logo, financial years, document numbering, print templates, and defaults for each module.
- **Approvals**: approval schemes with up to 3 stages, for documents (sales, purchase, leave, claims, payroll and more) and for direct changes to masters, settings and salaries (one person makes the change, another checks it). Approvers work from one queue (`/approvals/queue`) and get notices in the bell.
- **Activity log and Recover**: every change is logged with before / after values. Deleted masters and earlier versions of edited records can be restored from `/recover`.

### ERP (workspaces with ERP)

| Area | What users can do |
|---|---|
| Parties | Buyers, vendors, sales agents, logistics partners |
| Catalog & stock | Products with size / colour variants, categories, brands, units, bundles, stock on hand, stock audits, stock movements, barcode labels |
| Selling | Quotation → Sales Order → Dispatch Note → Sales Invoice → Customer Return / Credit Note |
| Buying | Purchase Order → Goods Received → Vendor Bill → Vendor Return / Debit Note |
| Store counter (POS) | Counter sessions with cash counts, barcode billing, discounts, coupons, memberships, split payments (cash, card, UPI), refunds, thermal / A4 receipts |
| Engagement | Promo codes, member plans, price offers, reward points, feedback |
| Cash & bank | Receipts and payments against invoices, bank accounts and activity, expenses, bank statement matching |
| Books | Chart of accounts, journals, general ledger, trial balance, profit & loss (invoices and payments post vouchers automatically) |
| Analyze | Report library with Excel / CSV export, dashboard, and deep dives into sales, buying, stock, parties and cash |

### HRMS (workspaces with HRMS)

| Area | What users can do |
|---|---|
| People | Employee records and history, directory, org tree, departments, designations, grades, assets, announcements |
| Time & leave | Daily and monthly attendance (with Excel import), shifts, shift rotation, day-wise roster, holiday calendars, corrections and regularization, leave requests, balances and calendar |
| **Geofencing** (new) | Draw circle or polygon work sites and restricted areas on the map, assign employees, see who is inside on a live map, view the entry / exit log, run reports (time inside, first entry / last exit) in Excel / CSV / PDF, and set tracking rules. Entries and exits are worked out by the server from the employee's phone readings |
| Payroll | Salary structures and heads, payroll runs (draft → approved → paid) with PF, ESI, PT and TDS, variable pay, overtime, holds, arrears, incentive, gratuity, F&F, payslip PDFs, payroll vouchers |
| Advance & claim | Advance and loan requests, claims, settlement through payroll, cash or bank |
| Contract labour | Contractors and workers, attendance, muster roll, overtime, incentive, labour payroll and wage sheets |
| Talent & letters | Job openings, candidates, appraisals, letter templates and issued letters |
| Reports | Salary register, PF ECR, ESI, bank transfer, statutory forms, custom report builder |

### Employees (self-service)

An employee with portal access signs in to their own **My Workspace**, on the web or in the app. There they can:

- punch in and out, and see their attendance calendar;
- ask for attendance corrections;
- apply for and track leave;
- download payslips;
- raise claims and request advances;
- if they are a reporting manager, decide their team's requests (Team Approvals);
- in the app, see **Work location**: their assigned sites on a map, whether they are inside, and their arrival / departure history. Location is used only for the sites HR assigned, after the employee allows it, and they can stop it (HR is told).

### Staffloom Android app

The app signs in with the same email and password as the web; there is no separate workspace ID. It shows each person only what their role allows:

- home dashboard;
- documents, masters and payments;
- reports;
- the approvals queue and notifications;
- stock and the barcode scanner;
- POS bills;
- for HR: payroll runs, variable pay, attendance sheets and the employee profile;
- for employees: the self-service screens above.

---

## Where to read more

- [README.md](README.md): what the application does, and how to run and deploy it
- [HRMS_README.md](HRMS_README.md): the HRMS product in detail, including selling accounts from the super admin portal
- [docs/geofencing.md](docs/geofencing.md): geofencing setup, API and deployment
- [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md): architecture and rules for changing the code
qq