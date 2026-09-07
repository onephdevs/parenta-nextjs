---
# Job: See who paid by apartment

**Replaces:** The APARTMENT-1 / APARTMENT-2 rental sheets (unit, due date, amount paid, date paid, electric, water, expenses, collection total).

**Who does this:** Office admin / Owner

**When:** During the month or at month close, to review one building or all buildings like the apartment Excel ledger. At cycle start, open the next 16th–15th period and enter electric, water, and expenses.

## Steps
1. Sidebar **Payments** → **Apartment records** (`/admin/reports/apartment-records`). Same page from **Reports** → **Apartment records**. Use **See all** for both buildings (then the **Balibago** / **Villasol** tabs), or pick one chip. Set **Billing period** (16th–15th cycle).
2. At cycle start, if **Add next period** is visible: click it → **Open {dates}**. That creates missing rent invoices for occupied units (future months stay draft). Do not use this to record cash. To look at a period already opened, only change **Billing period**.
3. Electric and water: **Import CSV** if you have the APRT. RECORDS file (drop `.xlsx` / CSV, check **Matched** vs **No room**, **Import {n} units**). Rent and expenses are not imported. Or **Edit bulk** → tick units → type amounts → **Unpaid** or **Paid** → **Save utilities** → **Done**. Type **0** to remove electric or water. Leave a field blank to leave that bill unchanged.
4. On the right, **Add expense** for a cost in this cycle (**Amount**, **Description**, **Category**, **Date** inside the 16th–15th; **Apartment** if **See all**). **Save expense**. Trash **Delete** on a row removes a mistaken line (confirm **Delete expense?**). Rent cash is still **Collect rent** (click a tenant row, or **Payments**). Optional: **Print**.

## Which button when
Use this table for the video walkthrough and for day-to-day.

| Control | When to use it | How | Do not use it for |
| --- | --- | --- | --- |
| **See all** / **Balibago** / **Villasol** | Choose whose ledger you are looking at. | **See all** = both buildings with tabs. One chip = that building only. | Recording rent. The chips only change the view. |
| Building tabs | Only when **See all** is on. | Click **Balibago** / **Villasol** to switch the tenant list and that building’s collection footer. | Switching the billing period (use the dropdown). |
| **Billing period** | Look at a 16th–15th cycle already opened. | Pick a labelled cycle (e.g. Jun 16–Jul 15). | Creating the next cycle — that is **Add next period**. |
| **Add next period** | Cycle start: the following 16th–15th is not open yet. Hidden when that period already exists, or if you are more than one cycle ahead. | Click **Add next period** → **Open {dates}**. Creates missing rent invoices for occupied units (future months stay draft). Then add electric, water, and expenses on that period. | Re-opening a period already in the dropdown. Rent cash still uses **Collect rent**. |
| **Import CSV** | You have the APRT. RECORDS spreadsheet (or a CSV) of electric and water for the cycle on screen. | Drop `.xlsx` / `.csv` (or **Download CSV template**) → check **Matched** / **No room** → **Import {n} units**. | Rent, expenses, or due dates. Those are not in the file. |
| **Edit bulk** | No spreadsheet, or you need to fix a few units’ electric / water (including **0**). | Tick units (or the header checkbox) → type amounts → **Unpaid** or **Paid** → **Save utilities** → **Done**. | Changing rent paid/unpaid. |
| **Unpaid** / **Paid** | After **Edit bulk**, for the amounts you are about to save. | **Unpaid** = still owes. **Paid** = already collected. Applies on **Save utilities**. | Leaving unsaved amounts — use **Save utilities** first. |
| **Save utilities** | You typed at least one electric or water amount on a ticked unit, including **0**. | Toast **Utilities saved**. **0** removes that bill for this cycle (cell goes back to **—**). Blank fields are left unchanged. | Exiting with **Done** only — that discards unsaved amounts. |
| **Done** | Leave bulk edit without (or after) saving. | Clears ticks and amount fields. | Saving — use **Save utilities** first. |
| **Add expense** | A cash-out belongs in this 16th–15th cycle. | **Amount**, **Description**, **Category**, **Date** (inside the cycle); **Apartment** if **See all**; **Save expense**. | Electric / water (use Import CSV or Edit bulk). |
| Expense **Delete** (trash) | A period expense was entered by mistake. | Click the trash → confirm **Delete expense?** The line leaves this cycle’s list and totals. | Changing the amount — open the row and use **Edit Expense**. |
| **View all** | You need the full Expenses list. | Opens `/admin/financial/expenses`. | Adding this period’s line — stay on **Add expense**. |
| Unit row | Open that tenant (or vacant room) to collect rent or check the lease. | Occupied → tenant profile. Vacant → room. Off during **Edit bulk**. | Typing rent on this page — there is no rent amount field here. |
| Expense row | Open that expense’s detail. | `/admin/financial/expenses/[id]` (**Edit Expense** / **Delete**). | Adding a new expense. |
| **Print** | Paper copy of the ledger on screen. | Browser print dialog. | Excel export — this page has no Export button. |
| **All reports** | Leave this ledger for another report. | Back to `/admin/reports`. | Switching buildings — use the chips. |

## Also on this page
**Header**
- Copy: **Who paid in each building this cycle. Open the next period, then add electric, water, and expenses.**
- **All reports** — back to the reports hub.
- **Print** — browser print of the current view (hidden on the printed page itself).

**Apartment + period bar**
- Chips: **See all**, then each building short name (**Balibago**, **Villasol**).
- **Billing period** select — labelled 16th–15th ranges, not calendar months.
- **Add next period** — only if the next cycle is allowed (one period ahead of the current Manila cycle). Dialog title **Add next billing period**. Confirm **Open {short dates}**. **Cancel**. Dialog copy: rent invoices for occupied units (skip if they already exist); then Import CSV / Edit bulk / Add expense; rent cash still **Collect rent**.

**Empty-period banner** (when collection, electric, water, and expenses are all zero)
- **Import CSV** or **Edit bulk** for electric and water. **Add expense** on the right. Rent invoices for occupied units are created when you open the next billing period.

**Tenant list toolbar**
- **Import CSV** — dialog **Import CSV**. Dropzone: **Drop the apartment records spreadsheet or CSV**. Hint: APRT. RECORDS (Balibago left, Villasol right) or `building,unit,electric,water` CSV. **Download CSV template**. Preview columns: **Unit**, **Electric**, **Water**, **Match**. Footer **Cancel** / **Import {n} units** (disabled until at least one row matches a room). Unmatched rows are skipped.
- **Edit bulk** becomes **Done** while editing.
- While bulk: **Unpaid** / **Paid** select (aria **Bill status**), **Save utilities**. Hint: **Tick units on the left. Electric and water become amount fields. Type 0 to remove a bill.**
- Header checkbox: **Select all units** / **Clear selection**.

**Tenant list**
- Columns: **Unit**, **Tenant**, **Due date**, **Electric**, **Water**, **Rent**.
- Due date is the lease due day mapped into this cycle, or the date paid once rent is collected.
- Rent status words: **Paid**, **Partial**, **Unpaid**, **Vacant**. Dot colour matches.
- Electric / water status: **Paid** / **Unpaid**, or **—** if none (including after you save **0**).
- Footer: **{Building} collection** with Electric, Water, Total.
- Click a row (not in bulk) → tenant if occupied, room if vacant.
- Empty: **No units in this view** / **No units match this status**.

**Expenses (right)**
- **Add expense** — dialog. Required: **Amount**, **Description**, **Date**. **Category**: **Cleaning**, **Maintenance**, **Repair**, **Upgrade**, **Garbage collection**, **Food allowance**, **Fuel / diesel**, **Staff salary**, **Refund**, **Cash allowance**, **Other**. **Apartment** required when **See all**. Date must be between the cycle start and end. **Save expense** / **Cancel**.
- Trash **Delete** (`Delete {description}`) — confirm **Delete expense?** / **Delete “{description}”? This cannot be undone.** The line is cancelled and drops off this cycle.
- **View all** → `/admin/financial/expenses`.
- Expense columns: **Expense**, **Category**, **Date**, **Amount**. Empty: **No expenses this period**. Footer **Total expenses**.

**Period summary**
- **Total collection**, **Electric**, **Water**, **Less expenses**, **Net income**, **Grand total**.
- **Ima cash allowance** / **Hardware / cheque** only if those amounts are not zero.
- With **See all**, the summary follows the active building tab.

**Not on this page**
- No search, pagination, column sort, bulk delete of units, or Excel/PDF export.
- No **Process Payment** / **Collect rent** button — go to **Payments** (or click the tenant row, then collect).
- Related reports: **Unit × Month Collections**, **Disbursement / Cash-flow**.

## Done when
Each unit shows rent, due date (from the lease, or date paid once collected), electric, water, and paid/unpaid status. A mistaken expense can be deleted from this page. Electric or water typed as **0** is gone after refresh. Collection, electric, water, and expenses match the period you selected.

## Watch out for
Use **Collect rent** to record a rent payment — there is no rent amount field here. Vacant meter amounts are not tenant collection. Import, bulk electric/water, and **Add expense** update the billing period on screen. You can only open one period ahead of the current cycle. **Save utilities** before **Done**, or typed amounts are lost. Type **0** in Electric or Water to remove that bill; leave the field blank to leave it unchanged. Expense **Date** outside the cycle on screen will not save. **Delete expense** cannot be undone from this screen.

## Video
https://youtu.be/UnoXLo2l17U
---
