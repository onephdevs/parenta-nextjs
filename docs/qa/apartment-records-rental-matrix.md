# Apartment records — rental scenario matrix

**Routes:** `/admin/reports/apartment-records`, `/admin/reports/apartment-records/status`,  
`POST /api/reports/apartment-records/occupant`, `move-out`, `mark-paid`, `mark-unpaid`, `utilities`, `period`, `export`  
**Training:** [apartment-records.md](../training/apartment-records.md)

Throwaway phones use prefixes `091799*` / journey phones. Specs purge after each case. Do not vacate real occupants outside the vacant test unit.

## Legend

| Covered-by | Meaning |
| --- | --- |
| `move-out-matrix` | [e2e/qa/move-out-matrix.spec.ts](../../e2e/qa/move-out-matrix.spec.ts) |
| `move-out-relet` | [e2e/qa/move-out-relet.spec.ts](../../e2e/qa/move-out-relet.spec.ts) |
| `meeting-journeys` | [e2e/qa/meeting-journeys.spec.ts](../../e2e/qa/meeting-journeys.spec.ts) |
| `move-in-matrix` | [e2e/qa/move-in-matrix.spec.ts](../../e2e/qa/move-in-matrix.spec.ts) |
| `mark-paid-matrix` | [e2e/qa/mark-paid-matrix.spec.ts](../../e2e/qa/mark-paid-matrix.spec.ts) |
| `period-rent-matrix` | [e2e/qa/period-rent-matrix.spec.ts](../../e2e/qa/period-rent-matrix.spec.ts) |
| `rent-gaps` | [e2e/qa/rent-gaps.spec.ts](../../e2e/qa/rent-gaps.spec.ts) |
| `unit-lease unit` | [test/unit/lib/services/unit-lease-service.test.ts](../../test/unit/lib/services/unit-lease-service.test.ts) |
| Checklist | Manual / concurrency — not automated in first pass |

---

## A. Move-in / occupant

| ID | Scenario | Expected | Covered-by |
| --- | --- | --- | --- |
| A1 | Blank name | Stand-in Tenant Unit N; occupied; no draft lease | move-in-matrix, unit-lease unit |
| A2 | Real name | Draft lease prepared; toast names tenant | move-in-matrix, meeting-journeys |
| A3 | Deposit only | Deposit ledger + payment; Deposit collected up | move-in-matrix |
| A4 | Advance only | Advance payment; rent invoice paid/applied; New tenant | move-in-matrix |
| A5 | Utility deposit only | Utility deposit on ledger | move-in-matrix |
| A6 | All three move-in amounts | All recorded; collection includes them | move-in-matrix, meeting-journeys |
| A7 | All zero | Lease created; no payments | move-in-matrix |
| A8 | Agreed rent above unit rent | Invoice / lease at agreed amount | move-in-matrix, move-out-relet H |
| A9 | Move-in on previous last day | Allowed | move-out-relet D |
| A10 | Edit: rename stand-in → real | Draft lease; name updates | move-in-matrix, move-out-relet G |
| A11 | Money on already-occupied unit | Ignored; no second deposit | move-in-matrix, unit-lease unit |
| A12 | Negative / non-numeric / >10M amounts | Refused; no lease | move-in-matrix, unit-lease unit |
| A13 | No rent and no property default | Refused `no_rent` | unit-lease unit |
| A14 | Move-in before previous end | Refused `overlaps_previous_tenant` | move-in-matrix, move-out-relet D |
| A15 | Invalid roomId | 400 | move-in-matrix |
| A16 | Double-submit Move in | One lease only | move-in-matrix |

---

## B. Mark paid / Mark unpaid

| ID | Scenario | Expected | Covered-by |
| --- | --- | --- | --- |
| B1 | Mark paid rent | Payment + invoice paid; collection up | mark-paid-matrix |
| B2 | Mark paid electric / water | Bills paid independently | mark-paid-matrix |
| B3 | Part-pay electric | Balance remains; status partial | mark-paid-matrix |
| B4 | Mark unpaid rent | Voids page payment; unpaid again | mark-paid-matrix |
| B5 | Mark unpaid utility | Bill pending; payments voided | mark-paid-matrix |
| B6 | After deposit apply: From deposit | Paid from deposit; not cash collection | mark-paid-matrix, move-out-matrix |
| B7 | Advance does not pay utilities | Electric/water stay unpaid | mark-paid-matrix |
| B8 | Pending portal receipt blocks Mark paid | 409 `pending_claim` | mark-paid-matrix |
| B9 | Mark paid when already paid | Already-paid message / no double pay | mark-paid-matrix |
| B10 | Mark paid vacant unit | Refused (no tenant) | mark-paid-matrix |
| B11 | Mark unpaid when already unpaid | Refused | mark-paid-matrix |
| B12 | Double-click Mark paid | One payment | mark-paid-matrix |
| B13 | Partial rent via Payments then Mark paid remainder | Only remainder collected | rent-gaps |

---

## C. Period / rent / status

| ID | Scenario | Expected | Covered-by |
| --- | --- | --- | --- |
| C1 | Dec period Nov 16–Dec 15 | Option present and selectable | period-rent-matrix, meeting-journeys |
| C2 | Add next period Dec 16–Jan 15 | Opens; invoices for occupied | period-rent-matrix, meeting-journeys |
| C3 | Open more than one period ahead | Refused | period-rent-matrix |
| C4 | Mid-cycle move-in | New tenant; invoice for current cycle | period-rent-matrix |
| C5 | Mid-cycle move-out | Moved out date; vacant counts | period-rent-matrix, move-out-matrix |
| C6 | Overdue / partial / paid / vacant / new badges | Status line + unit badges | period-rent-matrix, rent-gaps |
| C7 | Admin never unpaid/occupied totals | Admin excluded from unpaid/occupied | period-rent-matrix |
| C8 | Store counted when occupied | Store in occupied / has rent | period-rent-matrix |
| C9 | Pending for collection | Unpaid rent + utility balances | period-rent-matrix, rent-gaps |
| C10 | Export CSV/PDF | Valid files for period | meeting-journeys, period-rent-matrix |
| C11 | Status report buckets | Groups include vacant / unpaid / paid | meeting-journeys, period-rent-matrix |
| C12 | Expense date outside cycle | Save refused on the sheet | rent-gaps |
| C13 | Import unmatched unit skipped | Only matched electric/water; rent column ignored | rent-gaps |
| C14 | Settings calendar vs half-month | Dates move together | Gap → Checklist (smoke) |

---

## D. Utilities / expenses (rental-adjacent)

| ID | Scenario | Expected | Covered-by |
| --- | --- | --- | --- |
| D1 | Bulk edit save 1 unit | Delta POST; totals update | meeting-journeys, apartment-records.spec |
| D2 | Drafts survive reload then discard | Restored then cleared | draft-persist.spec |
| D3 | Building expense reduces net income | Net = collection − expenses | meeting-journeys |
| D4 | Deposit collected / balance on summary + dashboard | Same as sheet Held for tenants | meeting-journeys (summary); dashboard UI |

---

## E. Move-out / re-let (reference — already dense)

See move-out-matrix (24 cases) and move-out-relet (A–H). Do not rebuild.

---

## F. Concurrency / integrity (checklist)

| ID | Scenario | Expected | Covered-by |
| --- | --- | --- | --- |
| F1 | Move out then Set occupant same second | Second tenant starts clean | Checklist |
| F2 | Two browsers Mark paid same invoice | One payment | Checklist |
| F3 | Move out while Mark paid in flight | Consistent end state | Checklist |
| F4 | Double-click move-out | Once only | move-out-matrix 16 |

---

## Run

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3030 npx playwright test \
  e2e/qa/move-in-matrix.spec.ts \
  e2e/qa/mark-paid-matrix.spec.ts \
  e2e/qa/period-rent-matrix.spec.ts \
  e2e/qa/move-out-matrix.spec.ts \
  e2e/qa/move-out-relet.spec.ts \
  e2e/qa/meeting-journeys.spec.ts \
  --project=chromium
```
