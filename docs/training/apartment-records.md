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
| Unit row | See who is in the unit without leaving this page. | Side panel: name, phone, email, lease, and this period’s rent, electric, and water (from the page already loaded). **Mark paid** on an unpaid **Rent**, **Electric**, or **Water** line settles it in one click. **Payment** opens the full form for a partial or non-cash amount. **Full profile** opens the tenant page. Vacant units show no tenant. Off during **Edit bulk**. | Typing rent on this page — there is no rent amount field here. |
| **Mark paid** (unit panel) | The tenant already has an open rent invoice for this cycle, or the unit already has an electric or water bill, and the money is in hand. | **Rent**: records the invoice’s open balance as a cash payment dated today (or the nearest day inside the cycle), allocates it to that invoice, and gives an OR number and a receipt. **Electric** / **Water**: records the bill's open balance as a cash utility payment (with an OR number) and marks the bill paid. The row and **Total collection** update at once. For a tenant who pays only some of the bill, click **Part payment** on that line, type the amount received (less than what is owed) and **Record**; the line then reads **Paid ₱X · ₱Y owed** until the rest is paid. To undo rent, open the receipt and **Void** it. **Mark unpaid** on an electric or water bill voids the payments made from this page. If the bill was paid by a receipt recorded under **Payments** or imported from the ledger, the page asks you to void that receipt under **Payments** instead. | Collecting when the tenant uploaded a GCash receipt — confirm it under **Payments** → **Pending verification** instead (the button will say so). Also not for a unit with no open invoice for this cycle: use **Add next period** first, or **Payments**. |
| Expense row | Open that expense’s detail. | `/admin/financial/expenses/[id]` (**Edit Expense** / **Delete**). | Adding a new expense. |
| **Config** | Set the default rent, water, electric, and move-in deposits for the billing period on screen. | Beside **Print**. Opens a side panel. Each apartment is an accordion (open by default). Click **Edit** on one apartment at a time to change its amounts. Fields: **Rent**, **Water**, **Electric**, **Security deposit**, **Advance deposit**, **Utility deposit**. Starts at rent 4800, deposits 9600 / 4800 / 1000, Villasol water 153, Balibago water 194, electric 42. Rent and utility defaults are display only (not paid / Mark paid). Deposit defaults also fill **Set occupant**. **Save** confirms and updates only that apartment. **Use defaults** / **Cancel** apply to the apartment being edited. | Entering one unit’s different bill, rent, or move-in money. |
| **Print** | Paper copy of the ledger on screen. | Browser print dialog. | Excel export — this page has no Export button. |
| **All reports** | Leave this ledger for another report. | Back to `/admin/reports`. | Switching buildings — use the apartment buttons. |

## Also on this page
**Header**
- Copy: **Who paid in each building this cycle. Open the next period, then add electric, water, and expenses.**
- **All reports** — back to the reports hub.
- **Config** — side panel for this billing period. **Rates** lists Balibago and Villasol, each with **Rent**, **Water**, **Electric**, and move-in **Security deposit** / **Advance deposit** / **Utility deposit** (rent 4800, deposits 9600 / 4800 / 1000, Villasol water 153, Balibago water 194, electric 42). A unit with no amount shows that default, not 0. Deposit defaults also fill **Set occupant**. Hidden on the printed page.
- **Import CSV** — beside **Print**. Dialog **Import CSV**. Dropzone: **Drop the apartment records spreadsheet or CSV**. Hint: APRT. RECORDS (Balibago left, Villasol right) or `building,unit,electric,water` CSV. **Download CSV template**. Preview columns: **Unit**, **Electric**, **Water**, **Match**. Footer **Cancel** / **Import {n} units** (disabled until at least one row matches a room). Unmatched rows are skipped.
- **Print** — browser print of the current view (hidden on the printed page itself).

**Apartment tabs**
- **All apartments**, **Balibago**, and **Villasol** are tabs. The billing period, status counts, unit list, expenses, and summary inside the tab are for the selected apartment. Payment status is only on the status line. These tabs stay at the top while the unit list scrolls.
- **Billing period** and **Add next period** sit on the right of the apartment tabs. The select is labelled with 16th–15th ranges, not calendar months. That bar stays while the unit list scrolls. Expenses stay in the column on the right, just below the bar.
- **Add next period** — only if the next cycle is allowed (one period ahead of the current Manila cycle). Dialog title **Add next billing period**. Confirm **Open {short dates}**. **Cancel**. Dialog copy: rent invoices for occupied units (skip if they already exist); then Import CSV / Edit bulk / Add expense; rent payments are recorded from **Payment** on the unit panel, or Payments.

**Status line** (under the tabs and billing period)
- Counts for the units on screen: **{n} unpaid**, **{n} partial**, **{n} paid**, **{n} new**, **{n} vacant**. A count of 0 is left off. **{amount} rent still due** shows when rent is still owed.

**Empty-period banner** (when collection, electric, water, and expenses are all zero)
- **Import CSV** or **Edit bulk** for electric and water. **Add expense** on the right. Rent invoices for occupied units are created when you open the next billing period.

**Tenant list toolbar**
- Sits at the top of the unit list. Hint line: **Rent, electric and water for each unit this cycle.** While editing: **Every unit is ready for electric and water. Untick any unit to skip it. Type 0 to remove a bill.**
- **Edit bulk** becomes **Done** while editing, or **Discard changes** when amounts are typed but not saved.
- While bulk: **Unpaid** / **Paid** select (aria **Bill status for selected units**), **Save utilities**.
- Header checkbox: **Select all units** / **Clear selection**.

**Tenant list**
- With **All apartments**, each building has its own table with its name and occupied count at the top. With one building picked, there is one table.
- The open tab is the apartment on screen. **All apartments**, **Balibago**, or **Villasol** changes the ledger and the status counts inside that tab. **Hide units** / **Show units** on a building heading folds its table so the next building is closer; the building's collection line stays visible.
- Columns: **Unit**, **Note**, **Due date**, **Electric**, **Water**, **Rent**. The note field opens when you click the pen, then saves when you leave it. The tenant name stays on the unit panel. **Mark paid** and **Mark unpaid** appear when you hover that fee. **Mark unpaid** is only on a fee that is already paid. **Mark paid** is on unpaid and overdue fees.
- A paid amount is green with a check. An unpaid amount is black. An overdue amount is red, and the due date on that row is red too. **Vacant** and **New tenant** stay as a short label under rent.
- Due date is the lease due day mapped into this cycle, or the date paid once rent is collected.
- Footer: **{Building} collection** with Electric, Water, Total.
- Click a row (not in bulk) → tenant if occupied, room if vacant.
- Empty: **No units in this apartment yet.**

**Expenses (right)**
- **Add expense** — dialog. Required: **Amount**, **Description**, **Date**. **Category**: **Cleaning**, **Maintenance**, **Repair**, **Upgrade**, **Garbage collection**, **Food allowance**, **Fuel / diesel**, **Staff salary**, **Refund**, **Cash allowance**, **Other**. **Apartment** required when **All apartments** is selected. Date must be between the cycle start and end. **Save expense** / **Cancel**.
- Trash **Delete** (`Delete {description}`) — confirm **Delete expense?** / **Delete “{description}”? This cannot be undone.** The line is cancelled and drops off this cycle.
- Expenses are listed in two sections, as on the office sheet: **Monthly expenses** (costs that repeat every cycle: cleaning, garbage, diesel, salary, and the building electric and water bills) and **Other expenses** (one-offs: refunds, surveyor, repairs, supplies). Each section shows its item count and subtotal. The **Add expense** dialog has **Shows under**, which is set from the category (cleaning, garbage collection, fuel / diesel and staff salary start as Monthly) and can be changed.
- Each row shows the description, then date, apartment, and category underneath, with the **Amount** on the right. Empty: **No expenses this period. Use Add expense to record one.** Footer **Total expenses**.
- A building electric or water bill that you add as an expense (for example **Electric Bill Aprt-1 Balibago - June**) is counted once. The **Electric - Balibago** and **Water - Villasol** lines from unit readings only appear when no building bill was entered for that apartment.

**Occupancy**
- One block per apartment: **Occupied** (units with a tenant, plus **& Store** when the store is rented) and **Vacant**. **Admin** is not counted. Units are counted as they were in the cycle on screen.

**Period summary** (same order as the office sheet)
- **Collection · {apartment}** for each apartment when **All apartments** is selected, then **Total collection**: cash received in the cycle, including rent, electric, water, advance and deposits. Cheques are listed separately.
- **Less expenses**, then **Net income**.
- **Less cash allowance** and **Cash for deposit** (net income minus cash allowance) appear when there is a cash allowance or a cheque.
- **Plus cheque** (for example the hardware rental), then **Grand total**.
- **Billed this cycle**: **Rent**, **Electric**, **Water** charged on the ledger (vacant units not included in rent), and **Pending for collection** (unpaid or partial rent plus unpaid electric and water for occupied units, not taken off net income).
- **Held for tenants**: **Deposit collected** (security deposit received this cycle, already inside **Total collection**) and **Deposit balance** (still held at the end of the cycle).
- The summary label names the scope: **All apartments · {period}** or **{Building} · {period}**.

**Utility bills vs billed**
- Under Period summary, per apartment: the provider's electric and water bill (the **Electric Bill …** / **Water Bill …** expense) against the sum billed to units, and the **Difference**. A dash means no building bill is entered for the cycle.

**Running collection**
- **Previous collection**, **This cycle** and **Overall collection**. The office sheet types in a previous total by hand; the system can only add up the payments recorded in it. **How this is counted** lists each earlier cycle and links to it. When All apartments is selected there is also an **Overall** line per apartment.

**Opening balance** (once per apartment, not typed into code)
- **Set opening balance** on the Running collection card opens the **Opening balance** dialog. Check **Stands as of**: it defaults to the day before the cycle on screen starts (for 16 Jun – 15 Jul that is 15 Jun 2026).
- **Import from the sheet**: drop the same apartment records sheet you keep each cycle (.xlsx or .csv). The page reads the **Previous Total Collection** line under each apartment's collection, picks the apartment from the heading (for example “Aprt-1 Balibago Collection =”), and shows it with the sheet's own collection and overall figures so you can see the sheet adds up. If it cannot tell the apartment, choose it. Or click **Type an amount instead**.
- The dialog says how many pesos of payments the system already holds up to that date. They are counted inside the opening balance, not on top of it, so nothing is counted twice. Payments dated after it add to it.
- **Save opening balance**. Then **Previous collection** = opening balance + recorded payments after its date, and the reports (portfolio, collected amount, disbursement) use the same figure. **How this is counted** shows the opening balance with its date and source file.
- To change it, import or type again: the new figure replaces the old one. **Remove** returns that apartment to counting recorded payments only. Every save and removal is in **History** with who did it and the old and new amount.
- Viewing a cycle earlier than the opening balance's date does not include it.

**Paid from deposit, moved out**
- Rent covered by the tenant's deposit shows as paid with **From deposit** and is not part of **Total collection**, because no cash came in.
- The Admin (office) space is listed for its electric and water bills only. It has no rent, so it is never counted as unpaid, occupied or in the unit totals.
- **Pending for collection** counts the unpaid rent plus what is still owed on each bill. A bill that was part paid counts only its balance.
- A new tenant's first electric and water bills stay unpaid until you mark them paid. The advance and deposits do not pay them.
- A unit whose tenant left in the cycle shows **Moved out {date}** and, when a refund expense is recorded for that unit, **refund ₱X**. The unit panel shows the same line.

**Who is in a unit (you never create a lease by hand)**
- Open a **vacant** unit and click **Set occupant**. Name, phone, email and move-in date are optional. **Security deposit**, **Advance deposit**, and **Utility deposit** are required and must be greater than 0. **Move in** stays off until all three are entered. The system creates the tenant and the lease at the **unit's rent**, records those three payments, marks the unit occupied, and creates the rent invoice for the cycle on screen. A blank name keeps the stand-in "Tenant Unit N".
- Open an occupied unit and click **Edit occupant** to correct the name, phone, email or move-in date. This is how the stand-in names ("Tenant Unit 5") become real names. The lease and rent stay as they are.
- **Agreed rent** is only for an exception. Leave it empty and the lease follows the unit's rent. If you type a different amount, the dialog tells you the lease will charge that instead.
- **Move out** (bottom of the unit panel) asks for the last day in the unit, ends the tenancy, keeps the lease as history and marks the unit vacant.
- A unit marked occupied that has no lease gets one the first time you click **Mark paid**.
- Every night the system also fixes drift for you: units still at ₱0 take the property's default rent, the current cycle's rent invoices are created, invoices whose issue date has arrived are sent, late ones are marked overdue, and a payment saved without its unit is tied to the tenant's lease. Move out also cancels unpaid invoices that were never issued before the last day, and a change to a unit's rent updates its unsent rent invoices. To run it now, an admin can open `/api/cron/apartment-leases`.

**Rent is set in one place**
- Set the **default monthly rent** when you add a property (**Rent & deposits**). New units start with it, and units still at ₱0 take it when you save it.
- The **unit's rent** is the price list. Change it on the unit and every lease that follows it moves to the new rent from the next invoice. Invoices already issued do not change.
- A lease only keeps a different rent when you typed an **Agreed rent** for it.

**History**
- The **History** card (under Period summary) lists who changed what in the cycle on screen, newest first: rent or utilities marked paid or unpaid, utilities saved or imported, notes saved or cleared, expenses added or removed, and the period being opened. Opening a unit shows the same list for that unit only. That list stays the billing cycle on screen.
- Under the tenant in the unit panel, **Occupants** lists every stay in that unit, newest first: name, move-in to move-out (or Present), monthly rent, and the same badge as the room page (current, renewed, or moved out).
- Click a stay to open it. The panel widens. The top is the same order as Period summary: **Collection** (cash received, including a partial payment; a cheque is not in Collection), **Less expenses**, **Net**. When the stay has a cash allowance or a cheque, the statement continues with **Less cash allowance**, **Cash for deposit**, **Plus cheque**, and **Grand total**. Then **Billed** (rent, electric, and water charged, what is still pending, and any late fee) and **Held for tenants** (deposit collected, deposit balance, and notes for applied, refunded, kept, or deducted). Under that, one row per billing cycle shows **Due date**, **Electric**, **Water**, and **Rent**. A meter bill stays with the occupant who was in the unit when that bill started.
- Under the statement: the payments, invoices, and credits for that stay, then meter readings, documents (the name downloads the file), a renewal, the reservation that became the lease, move-out, maintenance, other people, assets, tasks, notes, and the change log. An empty section says None. **Back** returns to the unit.
- Notice given, with no lease end date yet, ends the stay on the notice date. A receipt split across invoices counts only this stay’s share, and the row shows that share of the original amount. A unit slice of a building meter bill is the charge. A deposit or credit with no payment and no invoice stays with the lease open on that day. A reservation deposit stays on the lease it became, including when it was paid before move-in. A repair, person, or appliance recorded on the unit without the other id stays with the occupant who owns that day. A task needs its date inside the stay. A payment with an uploaded receipt links to that file. Changes made on Apartment records follow the cycle they name.
- A building-wide cost (salary, garbage, the building electric bill) stays on the cycle sheet. Electric while the unit is vacant, and the office unit, stay there too. A meter bill that crosses move-out stays in full with the occupant who was in the unit on the day the bill started.
- **All history** opens **Activity** (`/admin/activity?source=apartment-records`) with every change made from this page, across cycles. Each entry shows the person who made it and the time.
- Entries are a record and cannot be edited or deleted from here.

**Not on this page**
- No search, pagination, column sort, bulk delete of units, or Excel/PDF export.
- No **Process Payment** / **Collect rent** button on the ledger. Open a unit, then **Payment**, or go to **Payments**.
- Related reports: **Unit × Month Collections**, **Disbursement / Cash-flow**.

## Done when
Each unit shows rent, due date (from the lease, or date paid once collected), electric, water, and paid/unpaid status. A mistaken expense can be deleted from this page. Electric or water typed as **0** is gone after refresh. Collection, electric, water, and expenses match the period you selected, and the Expenses card total matches **Less expenses** in the summary.

## Watch out for
Use **Mark paid** on the unit panel to settle an unpaid line, or **Payment** / **Payments** for a partial or non-cash amount — there is no rent amount field on the ledger. **Mark paid** needs an open rent invoice for the cycle (a unit with a tenant but no invoice is opened for you) and is blocked while a tenant receipt is waiting for confirmation. Clicking a unit stays on this page. Vacant meter amounts are not tenant collection. Import, bulk electric/water, and **Add expense** update the billing period on screen. You can only open one period ahead of the current cycle. **Save utilities** before **Done**. If you click **Done** with amounts still unsaved, the page asks before discarding them. Type **0** in Electric or Water to remove that bill; leave the field blank to leave it unchanged. Expense **Date** outside the cycle on screen will not save. **Delete expense** cannot be undone from this screen.

## Video
https://youtu.be/UnoXLo2l17U

## Move in, move out and occupant details

- **Set occupant (vacant unit):** name is optional. **Security deposit**, **Advance deposit**, and **Utility deposit** are required (each greater than 0), plus the date they were paid. They are recorded as payments and in the deposit ledger. A draft lease agreement is prepared when a real name is entered; a blank name keeps the stand-in "Tenant Unit N".
- **Move out:** if the tenant holds a deposit or has unpaid invoices, the dialog shows them. Choose how much of the deposit to apply to unpaid invoices (oldest first), how much to refund, and how much to keep. Anything unissued after the last day is cancelled.

## Export, status report, billing period and move-out notes

- **Export:** the Export menu on Apartment records downloads the period as CSV or PDF, and the status report as CSV or PDF. The records CSV can be imported again with Import CSV. That menu is the whole period, every unit. It does not change when you open one stay.
- **One stay:** on an open stay, **Export** downloads that person’s stay as a PDF, in the same order as the records PDF (summary, then the cycles). **Extract** downloads an Excel workbook. The Summary sheet is the statement. The Cycles sheet is Period, Electric, Water, and Rent. Further sheets (Readings, Payments, Deposits, Invoices, Expenses, Documents, Lease events, Move-out, Maintenance, People, Assets, Tasks, Notes, Changes) hold the rows behind the totals. A sheet with nothing in it still has its header. Document rows and a payment receipt link open the stored file.
- **Status report:** open `/admin/reports/apartment-records/status`. Units are grouped as overdue, unpaid, part paid, paid and vacant, with what is owed and the monthly rent lost to vacant units. The Export menu can also download it as CSV or PDF.
- **Billing period:** Settings → System → Billing period. Choose "Half-month (16th to 15th)" (December = Nov 16 to Dec 15) or "Per month (calendar month)" (December = Dec 1 to Dec 31). One setting for all properties. After the 16th, "today's period" moves to the next one.
- **Move-out note:** the Move out dialog writes a note about how the security deposit was applied, refunded or kept. You can edit it. It is saved on the lease and in the unit's history. A last day in the future is not accepted.
- **Dashboard:** the money block uses the same numbers as Apartment records: total collection (rent, utilities, advance and deposits), electricity, water and other expenses, net income (collections − expenses), deposit collected, deposit balance, and the grand total.
