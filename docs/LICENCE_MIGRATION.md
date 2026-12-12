# Migrating existing companies to the licence system

For: the product owner (Super Admin operator) and whoever deploys the server.
Applies to: companies that existed **before** licence keys (for example ASR) and are still on the "legacy" licence.

> Nothing here is automatic. A company is migrated only when you generate and apply a key for it. Until then it keeps behaving exactly as it does today.

---

## 1. How legacy companies work today (and why nothing breaks)

| | Legacy company (no key) | Company with a key |
|---|---|---|
| Source | Built from the `Business` fields: products, plan, `maxEmployees`, `subscriptionEndsAt` | The active licence key |
| Modules | Every HR module | Only the modules in the key (module-wise) or all |
| Employee limit | `maxEmployees` (blank = none) | Key's employee limit |
| Contractor / contract-worker limits | None | Key's two separate limits (blank = none) |
| Expiry | Checked at sign-in only (`SUBSCRIPTION_EXPIRED`) | Checked on **every** request; expired → signed out and sent to the public **Renew** screen (`LICENCE_EXPIRED`) |
| Super Admin can edit products / plan / limit / end date | Yes (company page, Subscription box) | **No.** Locked (409 `LICENCE_MANAGED`); only a new key changes them |

A trial (`TRIAL` key) is the same as a keyed company, with a short end date and the "Free trial" banner. Trials are only ever created as **new** workspaces; an existing company can never become a trial.

---

## 2. Before you migrate anyone (one-time, production server)

These must be done once, **before the first key is generated**.

1. **Create the three secrets.** Run once on any machine and keep the output safe:

   ```bash
   node -e "const c=require('crypto');const k=c.generateKeyPairSync('ed25519');console.log('LICENCE_PUBLIC_KEY='+Buffer.from(k.publicKey.export({type:'spki',format:'pem'})).toString('base64'));console.log('LICENCE_PRIVATE_KEY='+Buffer.from(k.privateKey.export({type:'pkcs8',format:'pem'})).toString('base64'));console.log('LICENCE_ENCRYPTION_KEY='+c.randomBytes(32).toString('base64'))"
   ```

2. **Put them in the server `.env`** (never in git):
   - `LICENCE_ENCRYPTION_KEY` – encrypts every stored licence.
   - `LICENCE_PRIVATE_KEY` – signs keys. **Only the Super Admin server** that issues keys needs it.
   - `LICENCE_PUBLIC_KEY` – verifies keys. Every install needs it.
3. **Back the secrets up** (password manager / vault).
   - Losing or changing `LICENCE_ENCRYPTION_KEY` makes every stored licence unreadable.
   - Changing `LICENCE_PRIVATE_KEY`/`PUBLIC_KEY` invalidates keys already issued.
   - In production, without these variables the server refuses to issue or read keys (`LICENCE_NOT_CONFIGURED`); the development fallback keys are **not** used.
4. **Email (optional but recommended):** set `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` so keys can be emailed as a `.lic` file. Without it, copy the key or download the `.lic` from the company page.
5. **Deploy the licence build** and let the pipeline finish. Check one legacy company: sign in, open Settings → Licence. It should say *"Your workspace was set up before licence keys. Nothing has changed for you."*
6. **Take a database backup** (full `mongodump`) before migrating the first real company.

---

## 3. Decide the plan for each company

Fill this in before touching the company (a table per company is enough):

| Item | Value |
|---|---|
| Company, registered email (the key is bound to this email) | |
| Current end date of subscription | |
| New licence start date | today (leave "Valid from" blank) |
| New end date (last day, included) | usually old end date + 1 year, or the renewal date you agreed |
| Products | ERP / HRMS as sold today |
| Modules | **Module-wise unticked = every module** (recommended for migration, nothing is taken away) |
| Employee limit | at least today's active employees plus headroom |
| Contractor / contract-worker limits | blank (= no limit) unless the contract says otherwise |
| Plan name | as sold (Starter / Growth / Enterprise) |

**Rules of thumb**
- **Do not reduce what they have today.** Migrating should keep every module and a limit not below current usage.
- Only **active** records count towards a limit (exited, inactive and deleted ones free their seat).
- A limit stops **new** additions, reactivations, imports and Recover restores. It never deletes or deactivates existing records. If you set a limit **below** today's usage, the company keeps what it has but cannot add anyone until it is under the limit again. Avoid this on migration.

---

## 4. Migrate one company (step by step)

1. Sign in to the Super Admin portal. Open **Companies → the company**.
2. Note the current *Employees x of y*, valid-until date and the registered email.
3. In the **Licence** box (it says *No licence key yet… runs on its subscription settings*), click **Generate licence key**.
4. Fill the form from your plan above:
   - Key type **New**, plan, *Valid from* blank (today), *Valid until* the agreed end date.
   - Tick the products. Leave **Module-wise licence** unticked to give every module.
   - Employee limit (and contractor / worker limits only if applicable).
   - Keep **Apply to this company now** ticked.
5. Click **Generate licence key**. You see *"Licence generated and applied."* and the key.
6. **Verify in the portal:** the Licence box shows the new validity, modules and *x of limit*; the Subscription box now says *"Managed by the licence key…"*.
7. **Verify as the company** (ask the owner, or use their login with their permission): sign in, Settings → Licence shows the dates, modules and seats; the dashboard and menus still show everything they had.
8. Copy the key (or use **.lic**) and send it to the owner with the end date, so they can renew later from Settings → Licence or the public Renew page.
9. Record it in your tracker: company, key id, valid-until, date applied.

Already-signed-in users keep working; their session picks up the new licence on the next refresh.

### Pilot first
Migrate **one low-risk company first**, let it run for a few days, then migrate the rest in batches.

---

## 5. What changes for the company after migration

- Settings → **Licence**: validity, days left, modules, seat usage, *Enter a licence key* box, history.
- From the end date (23:59:59 IST on the last day) they are signed out on the next request and sent to the **Renew** screen. They cannot sign in until a renewal key is applied. **Their data is kept.**
- Employees / contractors / workers beyond the key's limits cannot be added.
- Super Admin can no longer edit their products, plan, employee limit or end date directly.

---

## 6. Renewing later

Either:
- **Super Admin (hosted):** company page → Licence → **Renew / upgrade** → set the new end date (a renewal continues from the day after the current end) → *Apply now*; or
- **Owner:** Settings → Licence → paste/upload the key, or the public **Renew** page (works even when locked out).

A key ending earlier than the current licence is refused. Entering the same key twice changes nothing.

---

## 7. Rollback / things you cannot undo

- **Withdraw** (company page → Licence → Withdraw) on the *only active* key **locks the company out** (login refused, `LICENCE_EXPIRED`). It does **not** return the company to the legacy state.
- To restore access, generate and apply a new key (or Apply an issued-but-unapplied one).
- Take the backup in section 2 before the first migration; with it you can restore the company's `licenses` records and the `Business` fields (`products`, `plan`, `maxEmployees`, `subscriptionEndsAt`) if something goes wrong.

---

## 8. Troubleshooting

| Message / code | Meaning | Fix |
|---|---|---|
| `LICENCE_NOT_CONFIGURED` | Production env vars missing | Set the three variables (section 2), restart |
| `LICENCE_COMPANY_MISMATCH` | Key was issued for a different registered email | Generate the key from the correct company page |
| `LICENCE_KEY_EXPIRED` | Key's end date already passed | Generate a new key |
| `LICENCE_OLDER` | New key ends before the current licence | Use a later end date |
| `LICENCE_REVOKED` / `LICENCE_SUPERSEDED` | Key was withdrawn / replaced | Use the latest key |
| `LICENCE_MANAGED` (409) | Tried to edit a keyed company's subscription fields | Generate a renewal/upgrade key |
| `EMPLOYEE_LIMIT_REACHED` (and contractor / worker versions) | Seat limit reached | Raise the limit with an upgrade key, or deactivate someone |
| `MODULE_NOT_LICENSED` | Screen/API belongs to a module not in the key | Upgrade key with that module |
| Company cannot sign in, shows Renew | Key expired or withdrawn | Apply a renewal key |

---

## 9. Per-company checklist

- [ ] Production secrets set and backed up (one-time)
- [ ] Database backup taken
- [ ] Plan agreed (dates, modules, limits ≥ current usage)
- [ ] Key generated and **applied**
- [ ] Portal shows new validity / modules / seats
- [ ] Company sign-in checked, menus and dashboard unchanged
- [ ] Key sent to the owner
- [ ] Recorded in the tracker with the next renewal date

## 10. Not built yet (be aware)

- Hosted export and the ≥ 90-day purge of expired, never-renewed workspaces (needs your confirmation per company; nothing is deleted automatically).
- Automatic expiry-reminder emails (7 days / 1 day / expired).
- A first-run **Activate** screen for on-premise installs, and a script to generate the secrets (the command in section 2 does that for now).
