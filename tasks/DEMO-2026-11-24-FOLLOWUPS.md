# Demo follow-ups — Alfonso Properties (client demo, 24 Nov 2026)

Source: Gemini notes of the client demo with Abel Alfonso. Notes are auto-generated, so every item below was
checked against the code before it was listed. Freelance project target: **30 Dec 2026**.

## Office sidebar (confirmed after the notes)

Shown, in order: Dashboard, Inquiry, Apartment records, separator, Properties, Tenants, separator, Maintenance, Users, Activity.

Hidden (pages stay at their URLs): Leasing, Documents, Payments, Bills & Expenses, Utilities, Assets, Reports, Tasks, Feedback, Knowledge base.

Apartment records is its own item. It is no longer under Payments. Inquiry replaced Tasks. Recorded in `.cursor/rules/office-nav.mdc`.

## What the client actually told us (facts)

- Contract has **no fixed end date**. Minimum stay is **6 months**; it **auto-extends** if the tenant does not leave
  within 6 months. So refund eligibility = "stayed at least 6 months", not "reached lease end date".
- Some tenant names are not recorded yet — records are identified by **unit number**. Features must work from the unit.
- Deposit refund = deposit held − unpaid electric/water (and other deductions). Refund happens when the tenant
  completes the minimum stay.
- Billing cycle is the **16th → 15th** (example: Oct 16 – Nov 15). Everything per property/building
  (Apartment 1 / Apartment 2).
- Decision in meeting: use **standard deposit amounts**, not a fixed amount per listing.
- Abel saw a **total mismatch** between maintenance expenses and the summary bills.

## What already exists (do not rebuild)

| Area | Where |
| --- | --- |
| Utility bills (electric/water), CSV import, bulk entry, cost split | `/admin/bills-expenses/utility-bills`, apartment records **Import CSV** / **Edit bulk** |
| Add expense with category | apartment records **Add expense**, `/admin/financial/expenses` |
| Portfolio overview | `/admin/reports/portfolio` and Admin Home ledger |
| Move-out + refund worksheet | `/admin/leasing/moveouts/[id]` (amounts typed by hand) |
| Inquiries: search, filter, sort | `/admin/tenants/inquiries` |
| Dashboard quick links (Inquiries, Rent, Bills, Maintenance) | Admin Home |
| Edit checkboxes | Apartment records **Edit bulk** (electric/water only) |

---

## Easy (do first)

### TASK-D01: Add a "Gas" expense category
- Priority: 🟢 Low · Effort: 1 h · Status: [x] Code done, unit-tested · [ ] Manual UI check pending
- Why: Abel asked for a category for gas expenses incurred by tenants. Current list has no gas option.
- Acceptance criteria:
  - [ ] "Gas" appears in the Category list on apartment records Add expense and on the Expenses pages.
  - [ ] Gas expenses save, show with the label "Gas", and are included in expense totals and the report category list.
  - [ ] Free-typed `gas` / `lpg` values map to Gas instead of Other.
  - [ ] No DB migration needed (no CHECK constraint on `expenses.category`).
- Files: `src/lib/constants/bills-expenses.ts`, `src/components/domain/StatusBadges.tsx`,
  `src/components/features/dashboard/home/PortfolioLedger.tsx`

### TASK-D02: Unit field on apartment-records "Add expense"
- Priority: 🟢 Low · Effort: 1–2 h · Status: [x] Code done · [ ] Manual UI check pending (needs DB)
- Why: Demo showed unit-specific expenses (e.g. unit 21). The apartment-records dialog only asks for the apartment.
  `POST /api/expenses` already accepts `roomId`.
- Acceptance criteria:
  - [ ] Optional **Unit** select in the dialog, listing the chosen apartment's units.
  - [ ] Choosing a unit saves `roomId`; leaving it blank keeps a building-level expense.
  - [ ] Switching apartment clears the unit; unit list works with names missing (unit number only).
  - [ ] Expense row shows the unit when set.
- Files: `src/components/features/reports/ApartmentRecordsView.tsx`, possibly
  `src/lib/apartment-records-types.ts` and `src/lib/services/apartment-records-service.ts`

### TASK-D03: Portfolio report defaults to the 16th–15th cycle
- Priority: 🟢 Low · Effort: 1–2 h · Status: [x] Done
- Why: Client reviewed Oct 16 – Nov 15. `/admin/reports/portfolio` defaults to last month → today.
- Acceptance criteria:
  - [x] Page opens on the current billing cycle (Manila time) with matching start/end dates.
  - [x] Dates stay editable.
- Files: `src/app/admin/reports/portfolio/page.tsx`, `src/lib/billing-period-range.ts`
- Progress: Default range uses shared `manilaMonthRange()` (same as Apartment records / Admin Home ledger). Unit test in `test/unit/lib/billing-period-range.test.ts`.

---

## Medium

### TASK-M01: One set of period totals across every screen (fix the mismatch)
- Priority: 🔴 High · Effort: 4–6 h · Status: [ ] Backlog
- Progress: on the apartment records page, the Expenses card and the Period summary now use the same server totals
  (commit `df85d89`).
- Progress (uncommitted): shared rules live in `src/lib/services/period-money-rules.ts`. Apartment records, Admin Home
  ledger, Bills & Expenses report, the expense report in `reports-service.ts`, and the disbursement waterfall now import
  those helpers (`expenseLiveSql`, `operatingExpenseSql`, `cashAllowanceExpenseSql`) so operating expenses exclude
  cancelled rows and cash allowance / owner draws; Ima cash allowance is summed on its own line.
- Decided (uncommitted): unmetered building-level utility bills (not split to a unit) count in "Less expenses" on
  apartment records, the same as the Admin Home ledger. They appear in the Expenses card as read-only "Utility bill"
  rows (no edit or delete), so the rows add up to the total.
- Decided (uncommitted): electric and water entered per unit are rolled up per building into two read-only rows on the
  apartment records Expenses card, "Electricity — all units" and "Water — all units", and added to "Less expenses".
  Admin Home ledger does not include these rows yet.
- Decided (uncommitted): Bills & Expenses keeps counting every electric and water bill, including tenant-charged ones.
- Not verified yet: the figures against real data (no database access here). Check the same month on Admin Home and
  on apartment records after deploy.
- Finding: expense filters still differ on some screens.
  - Apartment records, Admin Home ledger, disbursement report: exclude **cancelled** and exclude **cash allowance /
    owner draw** from operating expenses (disbursement still sums **expenses table only**; it does not yet add
    unmetered or unit-rolled utility bills like apartment records "Less expenses").
  - Bills & Expenses report (`bills-expenses-report.ts`): operating expense rows use the shared helpers, but the report
    still lists every electric/water utility bill (including tenant-charged and any status) by design.
  - `portfolio-report.ts` and the financial dashboard are not on `period-money-rules.ts` yet.
- Acceptance criteria:
  - [ ] One shared definition of "operating expense", "cash allowance" and utility window, used by apartment records,
    Admin Home ledger, Bills & Expenses report, portfolio report and the financial dashboard.
  - [ ] Test that the same period gives the same totals on each screen.
  - [ ] Reproduce the figure Abel saw using the real data before and after; note the cause.
- Files: `src/lib/services/{apartment-records-service,portfolio-ledger-service,bills-expenses-report,portfolio-report,reports-service,disbursement-report}.ts`

### TASK-M02: Financial dashboard on the billing cycle
- Priority: 🟡 Medium · Effort: 4–6 h · Depends on: TASK-M01
- Why: It shows payments/invoices/occupancy only. Client expects apartment records, electric, water and maintenance
  expenses.
- Acceptance criteria:
  - [ ] 16th–15th period picker and a building filter.
  - [ ] Cards: collection, electric, water, expenses by category, net income, deposit balances.
  - [ ] Numbers match Admin Home ledger for the same period.
- Files: `src/app/admin/financial/dashboard/page.tsx`, `src/components/features/dashboard/DashboardClient.tsx`,
  `src/lib/services/dashboard-service.ts`

### TASK-M03: Portfolio overview breakdown per property
- Priority: 🟡 Medium · Effort: 3–5 h · Depends on: TASK-M01
- Acceptance criteria:
  - [ ] Per property/building: rent, electric, water, deposit balance, other expenses, net income.
  - [ ] Property dropdown plus "all properties" total.
- Files: `src/lib/services/portfolio-report.ts`, `src/app/admin/reports/portfolio/page.tsx`

### TASK-M04: Standard deposit as the default
- Priority: 🟡 Medium · Effort: 2–3 h
- Why: Decision in meeting — standard, not fixed. Building defaults also say "5 days validity / refundable after
  5 days", and that text is printed into leases.
- Acceptance criteria:
  - [ ] New buildings default to a standard deposit (months of rent); Fixed stays available but is not the default.
  - [ ] Lease agreement text states the 6-month minimum stay, not the 5-day wording.
  - [ ] Confirm the exact deposit size (see open questions).
- Files: `src/components/features/BuildingDepositFields.tsx`, `src/lib/services/lease-agreement-document.ts`,
  `src/lib/api/building-deposit-config.ts`

---

## Hard

### TASK-H01: Deposit refund that follows the 6-month rule
- Priority: 🔴 High · Effort: 8–12 h · Depends on: TASK-M04
- Today: refund amounts on the move-out worksheet are typed by hand; unpaid utility bills are not pulled in;
  nothing checks the minimum stay.
- Acceptance criteria:
  - [ ] Building setting: minimum stay (months, default 6) and "deduct unpaid utilities".
  - [ ] Worksheet pre-fills: held deposit − unpaid electric/water − itemized deductions. Operator can override.
  - [ ] Shows "stayed N months" and warns when under the minimum stay (policy for early leavers to be confirmed).
  - [ ] Works from the unit when the tenant name is missing.
  - [ ] Finalizing writes the refund to the deposit ledger and as a Refund expense in the right period.
  - [ ] Unit tests for the calculation (under/over minimum stay, no unpaid bills, unpaid bills > deposit).
- Files: `src/lib/services/moveout-inspection-service.ts`, `src/lib/constants/moveout-inspection.ts`,
  `src/app/admin/leasing/moveouts/[id]/page.tsx`

### TASK-H02: Apartment-records editing beyond electric/water
- Priority: 🟡 Medium · Effort: 4–8 h · Blocked: need client to say what they want to edit
- Today: Edit bulk covers electric and water only. Rent paid/unpaid and due date cannot be changed there.

---

## Backlog (parked, not for now)

### TASK-B01: Update training recordings for the new apartment records and sidebar
- Priority: 🟢 Low · Effort: 1–2 h · Status: [ ] Backlog · Parked by Adrian: focus stays on the apartment records page.
- Why: `e2e/training-recordings/reports-module.spec.ts` still opens **Payments → Apartment records** (`openNav`, around
  line 77). Apartment records is now a top-level sidebar item, so the recording will fail there. It also clicks
  **Done** and the old building-tab flow.
- Acceptance criteria:
  - [ ] Recording opens Apartment records from the sidebar and follows the new All apartments / building buttons.
  - [ ] Recording runs green against a local database.
  - [ ] Matching guide `docs/training/apartment-records.md` checked against the recording.
- Files: `e2e/training-recordings/reports-module.spec.ts`, `docs/training/apartment-records.md`

---

## Open questions for the client

1. If a tenant leaves **before 6 months**, is the whole deposit forfeited, or partly refunded?
2. How big is the standard deposit (how many months of rent), and is it the same for both apartments?
3. What exactly should "edit" change on apartment records — rent paid/unpaid, due date, tenant name, or amounts?
4. Reports, Payments, and the other hidden modules are off the sidebar. Their pages stay at the same URLs. Confirm later if any of those pages should be removed, not only hidden.
5. "Reviewing feedback" under inquiries — is that website inquiry notes or the new Feedback survey?
