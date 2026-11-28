---
# Job: See who paid by apartment

**Replaces:** The APARTMENT-1 / APARTMENT-2 rental sheets (unit, due date, amount paid, date paid, electric, water, expenses, collection total).

**Who does this:** Office admin / Owner

**When:** During the month or at month close, to review one building or all buildings like the apartment Excel ledger. At cycle start, open the next 16th–15th period and enter electric, water, and expenses.

## Steps
1. Sidebar **Apartment records** (`/admin/reports/apartment-records`). Pick **All apartments** to see both buildings (each building has its own table), or pick **Balibago** or **Villasol** for one building. Set **Billing period** (16th–15th cycle).
2. At cycle start, if **Add next period** is visible: click it → **Open {dates}**. That creates missing rent invoices for occupied units (future months stay draft). Do not use this to record cash. To look at a period already opened, only change **Billing period**.
3. Electric and water: **Import CSV** if you have the APRT. RECORDS file (drop `.xlsx` / CSV, check **Matched** vs **No room**, **Import {n} units**). Rent and expenses are not imported. Or **Edit bulk** → every unit is ready at once → type amounts (untick any unit to skip it) → **Unpaid** or **Paid** → **Save utilities** → **Done**. Type **0** to remove electric or water. Leave a field blank to leave that bill unchanged.
4. On the right, **Add expense** for a cost in this cycle (**Amount**, **Description**, **Category**, **Date** inside the 16th–15th; **Apartment** if **All apartments** is selected). **Save expense**. Trash **Delete** on a row removes a mistaken line (confirm **Delete expense?**). Click a unit row to open that tenant in a side panel. On an unpaid line, **Mark paid** settles it in one click (see the table below). **Payment** on the panel is for partial or non-cash amounts. Optional: **Print**.

## Which button when
Use this table for the video walkthrough and for day-to-day.

| Control | When to use it | How | Do not use it for |
| --- | --- | --- | --- |
| **All apartments** / **Balibago** / **Villasol** | Choose whose ledger you are looking at. | **All apartments** = both buildings, one table each, with one total for everything. A building button = that building only. | Recording rent. The buttons only change the view. |
| **Billing period** | Look at a 16th–15th cycle already opened. | Pick a labelled cycle (e.g. Jun 16–Jul 15). | Creating the next cycle — that is **Add next period**. |
| **Add next period** | Cycle start: the following 16th–15th is not open yet. Hidden when that period already exists, or if you are more than one cycle ahead. | Click **Add next period** → **Open {dates}**. Creates missing rent invoices for occupied units (future months stay draft). Then add electric, water, and expenses on that period. | Re-opening a period already in the dropdown. |
| **Import CSV** | You have the APRT. RECORDS spreadsheet (or a CSV) of electric and water for the cycle on screen. | Drop `.xlsx` / `.csv` (or **Download CSV template**) → check **Matched** / **No room** → **Import {n} units**. | Rent, expenses, or due dates. Those are not in the file. |
| **Edit bulk** | No spreadsheet, or you need to fix a few units’ electric / water (including **0**). | Click **Edit bulk** (all units are selected and ready) → type amounts (untick a unit to skip it) → **Unpaid** or **Paid** → **Save utilities** → **Done**. | Changing rent paid/unpaid. |
| **Unpaid** / **Paid** | After **Edit bulk**, for the amounts you are about to save. | **Unpaid** = still owes. **Paid** = already collected. Applies to every ticked unit on **Save utilities**. | Leaving unsaved amounts — use **Save utilities** first. |
| **Save utilities** | You typed at least one electric or water amount on a ticked unit, including **0**. The button shows how many units will be saved, for example **Save 6 units**. | Toast **Utilities saved**. **0** removes that bill for this cycle (cell goes back to **—**). Blank fields are left unchanged. | Nothing to save: the button stays off until you change an amount. |
| **Done** | Leave bulk edit after saving. | Clears ticks and amount fields. If you typed amounts that are not saved yet, the button reads **Discard changes** and the page asks before it throws them away. | Saving — use **Save utilities** first. |
| **Add expense** | A cash-out belongs in this 16th–15th cycle. | **Amount**, **Description**, **Category**, **Date** (inside the cycle); **Apartment** if **All apartments** is selected; **Save expense**. | Electric / water (use Import CSV or Edit bulk). |
| Expense **Delete** (trash) | A period expense was entered by mistake. | Click the trash → confirm **Delete expense?**. The line leaves this cycle’s list and totals. | Changing the amount — open the row and use **Edit Expense**. |
| **View all expenses** | You need the full Expenses list. | Opens `/admin/financial/expenses`. | Adding this period’s line — stay on **Add expense**. |
| Unit row | See who is in the unit without leaving this page. | Side panel: name, phone, email, lease, and this period’s rent, electric, and water (from the page already loaded). **Mark paid** on an unpaid **Rent**, **Electric**, or **Water** line settles it in one click. **Payment** opens the full form for a partial or non-cash amount. **Full profile** opens the tenant page. Vacant units show no tenant. Off during **Edit bulk**. | Typing rent on this page — there is no rent amount field here. |
| **Mark paid** (unit panel) | The tenant already has an open rent invoice for this cycle, or the unit already has an electric or water bill, and the money is in hand. | **Rent**: records the invoice’s open balance as a cash payment dated today (or the nearest day inside the cycle), allocates it to that invoice, and gives an OR number and a receipt. **Electric** / **Water**: marks that bill paid. The row and totals update at once. To undo rent, open the receipt and **Void** it. | Collecting when the tenant uploaded a GCash receipt — confirm it under **Payments** → **Pending verification** instead (the button will say so). Also not for a unit with no open invoice for this cycle: use **Add next period** first, or **Payments**. |
| Expense row | Open that expense’s detail. | `/admin/financial/expenses/[id]` (**Edit Expense** / **Delete**). | Adding a new expense. |
| **Print** | Paper copy of the ledger on screen. | Browser print dialog. | Excel export — this page has no Export button. |
| **All reports** | Leave this ledger for another report. | Back to `/admin/reports`. | Switching buildings — use the apartment buttons. |

## Also on this page
**Header**
- Copy: **Who paid in each building this cycle. Open the next period, then add electric, water, and expenses.**
- **All reports** — back to the reports hub.
- **Print** — browser print of the current view (hidden on the printed page itself).

**Apartment + period bar**
- Apartment buttons: **All apartments**, then each building short name (**Balibago**, **Villasol**). Only one is selected at a time.
- **Billing period** select — labelled 16th–15th ranges, not calendar months.
- **Add next period** — only if the next cycle is allowed (one period ahead of the current Manila cycle). Dialog title **Add next billing period**. Confirm **Open {short dates}**. **Cancel**. Dialog copy: rent invoices for occupied units (skip if they already exist); then Import CSV / Edit bulk / Add expense; rent payments are recorded from **Payment** on the unit panel, or Payments.

**Status line** (above the ledger)
- One line for the units on screen: **{n} unpaid**, **{n} partial**, **{n} paid**, **{n} vacant** (plus **{n} new** when there are new tenants), and **{amount} rent still due this cycle** when anything is owed.

**Empty-period banner** (when collection, electric, water, and expenses are all zero)
- **Import CSV** or **Edit bulk** for electric and water. **Add expense** on the right. Rent invoices for occupied units are created when you open the next billing period.

**Tenant list toolbar**
- Hint line: **Rent, electric and water for each unit this cycle.** While editing: **Every unit is ready for electric and water. Untick any unit to skip it. Type 0 to remove a bill.**
- **Import CSV** — dialog **Import CSV**. Dropzone: **Drop the apartment records spreadsheet or CSV**. Hint: APRT. RECORDS (Balibago left, Villasol right) or `building,unit,electric,water` CSV. **Download CSV template**. Preview columns: **Unit**, **Electric**, **Water**, **Match**. Footer **Cancel** / **Import {n} units** (disabled until at least one row matches a room). Unmatched rows are skipped.
- **Edit bulk** becomes **Done** while editing, or **Discard changes** when amounts are typed but not saved.
- While bulk: **Unpaid** / **Paid** select (aria **Bill status for selected units**), **Save utilities**.
- Header checkbox: **Select all units** / **Clear selection**.

**Tenant list**
- With **All apartments**, each building has its own table with its name and occupied count at the top. With one building picked, there is one table.
- Columns: **Unit**, **Note**, **Due date**, **Electric**, **Water**, **Rent**. The note field opens when you click the pen, then saves when you leave it. The tenant name stays on the unit panel. **Mark paid** and **Mark unpaid** appear when you hover that fee. **Mark unpaid** is only on a fee that is already paid. **Mark paid** is on unpaid and overdue fees.
- A paid amount is green with a check. An unpaid amount is black. An overdue amount is red, and the due date on that row is red too. **Vacant** and **New tenant** stay as a short label under rent.
- Due date is the lease due day mapped into this cycle, or the date paid once rent is collected.
- Footer: **{Building} collection** with Electric, Water, Total.
- Click a row (not in bulk) → tenant if occupied, room if vacant.
- Empty: **No units in this apartment yet.**

**Expenses (right)**
- **Add expense** — dialog. Required: **Amount**, **Description**, **Date**. **Category**: **Cleaning**, **Maintenance**, **Repair**, **Upgrade**, **Garbage collection**, **Food allowance**, **Fuel / diesel**, **Staff salary**, **Refund**, **Cash allowance**, **Other**. **Apartment** required when **All apartments** is selected. Date must be between the cycle start and end. **Save expense** / **Cancel**.
- Trash **Delete** (`Delete {description}`) — confirm **Delete expense?** / **Delete “{description}”? This cannot be undone.** The line is cancelled and drops off this cycle.
- **View all expenses** → `/admin/financial/expenses`.
- Expense columns: **Expense**, **Category**, **Date**, **Amount**. Empty: **No expenses this period. Use Add expense to record one.** Footer **Total expenses**.

**Period summary**
- **Rent**, **Electric**, and **Water** are the charges on the ledger for this cycle. Vacant units are not included in rent.
- **Total collection** is cash already received. **Net income** is that amount minus **Less expenses**.
- **Pending for collection** sits under **Total collection** and above **Less expenses**. It is unpaid or partial rent plus unpaid electric and water for occupied units. It is not taken off **Net income**.
- **Grand total** appears as its own line only when a **Cash allowance** or **Cheque** adjustment is not zero. Otherwise **Net income** is the bottom line.
- **Deposit collected** is security deposit received during this cycle. **Deposit balance** is what is still held at the end of the cycle. Both sit under net income and are not taken off it.
- **Cash allowance** / **Cheque** only if those amounts are not zero.
- The summary label names the scope: **All apartments · {period}** or **{Building} · {period}**.

**Not on this page**
- No search, pagination, column sort, bulk delete of units, or Excel/PDF export.
- No **Process Payment** / **Collect rent** button on the ledger. Open a unit, then **Payment**, or go to **Payments**.
- Related reports: **Unit × Month Collections**, **Disbursement / Cash-flow**.

## Done when
Each unit shows rent, due date (from the lease, or date paid once collected), electric, water, and paid/unpaid status. A mistaken expense can be deleted from this page. Electric or water typed as **0** is gone after refresh. Collection, electric, water, and expenses match the period you selected, and the Expenses card total matches **Less expenses** in the summary.

## Watch out for
Use **Mark paid** on the unit panel to settle an unpaid line, or **Payment** / **Payments** for a partial or non-cash amount — there is no rent amount field on the ledger. **Mark paid** needs an open rent invoice for the cycle and is blocked while a tenant receipt is waiting for confirmation. Clicking a unit stays on this page. Vacant meter amounts are not tenant collection. Import, bulk electric/water, and **Add expense** update the billing period on screen. You can only open one period ahead of the current cycle. **Save utilities** before **Done**. If you click **Done** with amounts still unsaved, the page asks before discarding them. Type **0** in Electric or Water to remove that bill; leave the field blank to leave it unchanged. Expense **Date** outside the cycle on screen will not save. **Delete expense** cannot be undone from this screen.

## Video
https://youtu.be/UnoXLo2l17U
