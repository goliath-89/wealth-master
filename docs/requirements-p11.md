# Wealth Master — P11 requirements: Rich Life, budget, household

**Version** 1.1 — accepted 8 December 2026. Q7 decides whether FR-13b is built at all
**Date** 20 September 2026
**Owner** Pradheep
**Extends** `docs/requirements.md` v1.0 with FR-11, FR-12 and FR-13
**Companion to** `docs/decisions/002-household-merge.md`
**Phase name** P11. Drafted on 20 September 2026 as "P7"; renamed on 8 December 2026 because P7 was already the chart-hover phase (P7.1–P7.5).

---

## 1. Why these three, and why together

Wealth Master answers what the owner is worth and where it is going. It says almost nothing
about the money that passes through each month. Three requests close that gap:

1. **Rich Life guide** — is the month's money split sensibly (Conscious Spending Plan)?
2. **Budget** — what is being spent, on what, against what was planned?
3. **Household** — two people, one set of finances, each able to enter their own figures.

They are specified together because they are not independent. The CSP's denominator is
take-home pay — and in a household there are two. The CSP's two largest bars are fixed costs
and guilt-free spending, which only the budget module can measure. And a budget entered by
two people is a merge problem before it is a budget problem.

**The sequencing that falls out of that: household first, budget second, CSP last.** Built
in the order they were asked for, the CSP would be written against one person's income and
migrated twice.

### What each one costs against the existing spec

| Feature | Collides with | Resolution |
|---|---|---|
| Rich Life / CSP | Nothing | New FR-11. No engine changes; two new pure functions |
| Budget | **NG1** — "not a budgeting or expense-categorisation app" | NG1 is amended, not deleted. See §3.1 |
| Budget — screenshot OCR | **FR-10.8 Won't**, **G6**, **SEC-9** | Not built. Text-based PDF only. See §3.4 |
| Household | **NG4** — "not multi-user" | NG4 amended to *one household, not one person*. See §4.1 |
| Household — both editing | **ADR 001** single-writer model | ADR 001's own "revisit if" clause fires. See ADR 002 |

---

## 2. FR-11 — Rich Life guide (Conscious Spending Plan)

### 2.1 What it is

A screen that takes the four bands of Ramit Sethi's Conscious Spending Plan and reports the
household's actual split against them.

| Band | Target | What counts |
|---|---|---|
| Fixed costs | 50–60% | Rent or mortgage, utilities, groceries, insurance, car payments, minimum debt payments |
| Investments | 10% or more | Retirement and investment contributions |
| Savings | 5–10% | Emergency fund, down payments, travel, specific purchases |
| Guilt-free spending | 20–30% | Everything else, spent without guilt |

**The page reports plan against actual, not a plan.** The bands are the plan; the figures
beside them come from recorded data wherever recorded data exists. This is the same stance as
realised-versus-advertised yield (G5): the app's job is to say what actually happened.

### 2.2 Where each figure comes from

Two of the four bands are computable today from contributions already recorded per month.
Two are not, until FR-12 lands.

| Band | Source | Available |
|---|---|---|
| Investments | Contributions to `investment` and `retirement` class accounts | Now |
| Savings | Contributions to `cash` class accounts | Now |
| Fixed costs | Sum of budget categories flagged `fixed` | With FR-12 |
| Guilt-free | Sum of budget categories flagged `guiltFree` | With FR-12 |

Until FR-12, fixed costs and guilt-free are entered as two figures, and the screen says which
bars are measured and which were typed. A typed bar and a measured bar must never look alike.

### 2.3 The denominator — decided

Income is **take-home pay grossed up by the owner's own EPF contribution**. EPF is deducted
before take-home in Malaysia, so counting it as Investments against a post-EPF denominator
reports roughly 25% and flatters every month. Grossing up puts EPF inside the 10% band, which
is where Ramit puts a 401(k), and makes the band mean what he intended.

The employer's 13% is **not** in the denominator. It is not the owner's money to allocate, and
including it would make the fixed-cost percentage look artificially healthy.

Both figures are stated on screen: "Take-home RM X + EPF RM Y = RM Z used for these
percentages."

### 2.4 Requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-11.1 | Four CSP bands with the owner's actual split against each target range | Should |
| FR-11.2 | Investments and Savings bands derived from recorded contributions, not typed | Should |
| FR-11.3 | Income grossed up by the employee EPF contribution, with both figures shown | Should |
| FR-11.4 | Every band states whether it is measured or entered by hand | Must if FR-11.1 |
| FR-11.5 | A band outside its range is named with the ringgit amount that would bring it in | Should |
| FR-11.6 | Targets are editable — the bands are a starting point, not a rule | Should |
| FR-11.7 | Per person and household-wide views, once FR-13 lands | Could |
| FR-11.8 | Method credited and linked to its source; no third-party text or layout reproduced | Must if FR-11.1 |
| FR-11.9 | Trend of each band over the last 12 months | Could |

### 2.5 What this is not

Not a coach. The screen states the numbers and the gap; it does not tell the owner to cancel
subscriptions. The existing warning boxes set the tone: concentration "is not a mistake, it is
a position". The same applies to a 35% guilt-free month.

**On the source material.** The four percentage bands are a method, and methods are not
copyrightable. The CSP spreadsheet's layout, its wording, and the published image are the
author's expression and are not reproduced. The screen is built from the app's own components,
credits Ramit Sethi by name, and links to iwillteachyoutoberich.com. `default-src 'none'`
prevents hotlinking the image in any case.

---

## 3. FR-12 — Budget and expenses

### 3.1 NG1, amended

The original non-goal:

> **NG1** — Not a budgeting or expense-categorisation app. Day-to-day spending stays with the
> Receipts Tracker; Wealth Master consumes summary totals from it, not individual receipts.

Amended to:

> **NG1 (v2)** — Not a receipt-capture or transaction-categorisation service. Wealth Master
> records spending at **category-month** granularity as its permanent record, and keeps
> individual transactions for recent months only, as evidence behind those totals. Receipt
> capture and per-receipt tax tagging stay with the Receipts Tracker.

The reason to amend rather than delete: the app already asks the owner to type
`settings.monthlyExpenses`, and uses that typed number as the denominator for emergency runway
and savings rate. Two headline figures rest on a guess. Measuring spending replaces the guess
— **that** is the case for this module, not budgeting for its own sake.

R6 ("scope creep into full budgeting") is retired and replaced by R6 (v2): *the transaction
store outgrows the file*. See §3.5.

### 3.2 Data model

Three new entity lists, schema v13 (v12 went to FR-13a, which shipped first and added `people` and a `person` field):

| List | Holds | Lifetime |
|---|---|---|
| `categories` | Name, kind (`fixed`, `investment`, `savings`, `guiltFree`), archived | Permanent |
| `budgets` | Category, period or standing, planned amount, person | Permanent |
| `expenses` | Date, amount, category, merchant, note, source document, person | Recent months only |
| `categoryTotals` | Category, period, amount, whether rolled or live | Permanent |

`categoryTotals` is the permanent record. `expenses` is detail that rolls into it. Every record
carries `updatedAt`, `deviceId` and `deleted` like everything else, so the merge engine of
FR-13 covers them with no special cases.

The CSP's `kind` field is why FR-11 and FR-12 share a taxonomy: a category is tagged once, and
both the budget screen and the CSP read the same tag.

### 3.3 Requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-12.1 | Categories with a CSP kind, created and archived like every other entity | Must if FR-12 |
| FR-12.2 | A monthly budget per category, with a standing amount that applies until changed | Must if FR-12 |
| FR-12.3 | Actual against budget per category per month, with the variance named in ringgit | Must if FR-12 |
| FR-12.4 | Expenses entered by hand, with date, amount, category and merchant | Must if FR-12 |
| FR-12.5 | Import a text-based PDF statement, proposed for review, never written unseen | Should |
| FR-12.6 | Rules mapping a merchant string to a category, built up from the owner's corrections | Should |
| FR-12.7 | An uncategorised expense is reported and counted as uncategorised, never guessed | Must if FR-12.5 |
| FR-12.8 | Imported lines reconciled against the statement's own total; disagreement reported, never adjusted | Must if FR-12.5 |
| FR-12.9 | Months older than a configurable window roll to category totals; detail is dropped with warning | Should |
| FR-12.10 | `settings.monthlyExpenses` derived from measured spending when it exists, with the typed figure as fallback | Should |
| FR-12.11 | Spending trend per category over time | Could |
| FR-12.12 | Expense import is one undoable action, as every other import is | Must if FR-12.5 |

### 3.4 Extraction — what is buildable, and what is not

**Screenshots and photographs are not built.** FR-10.8 already rules this out — *"a wrong
balance that looks right is the failure this project exists to avoid"* — and nothing has
changed: offline OCR of a phone screenshot is not achievable at acceptable accuracy, and a
cloud OCR call breaks G6 and SEC-9. Auto-categorisation by a language model has the same
problem: it needs either a server or tens of megabytes of model, and it guesses.

**Text-based PDF statements are buildable**, and FR-10.5 already anticipates them
("degrading to raw text"). The approach:

1. Parse the PDF's object table and locate content streams.
2. Inflate them with `DecompressionStream`, already used by `xlsx.js` to read `.xlsx` without a
   library. Same trick, same CSP, no new dependency.
3. Extract text-showing operators with their positions, group by line, sort by column.
4. Per-issuer parsers recognise a known statement layout; an unrecognised one degrades to raw
   text with the columns mapped by hand, exactly as FR-10.5 specifies.
5. Reconcile the extracted lines against the statement's own total before proposing anything.

**Categorisation is rules-based, not learned.** `GRAB*` → Transport, `99 SPEEDMART` →
Groceries. The owner corrects a line once and the rule is offered for next time. This is
deterministic, auditable, works offline, and — unlike a model — is wrong in ways that are
visible and fixable. An unmatched merchant is reported as uncategorised, never assigned a
plausible guess.

**Risk, stated plainly.** A PDF text extractor is the least certain piece of this plan.
Well-behaved statements with WinAnsi-encoded fonts are straightforward; subset fonts with
custom CMaps are harder; scanned statements are impossible. **Before any of FR-12.5 is built,
one real statement should be tested** to establish which case applies. That test costs an hour
and could save a week. If the bank also offers CSV or Excel transaction export, that path is
dramatically cheaper and more reliable, and should be preferred wherever it exists.

### 3.5 R6 (v2) — the transaction store outgrows the file

At roughly 300 transactions a month, expenses add about 700KB a year to a file that is cached
whole in `localStorage`, where the practical ceiling is 5–10MB. Unbounded retention hits that
in five to seven years, and the failure mode is a save that silently fails.

FR-12.9 is the mitigation and is not optional: detail older than the window rolls into
`categoryTotals` and the transactions are dropped. The totals — the thing any trend or CSP
figure actually reads — are permanent. The store already handles a failed write by keeping
in-memory state; a quota warning should be added alongside.

---

## 4. FR-13 — Household

### 4.1 NG4, amended

> **NG4** — Not multi-user. Single owner, optional read-only share.

Amended to:

> **NG4 (v2)** — One household, not one person, and not a service. Two people may hold and
> edit the same data from their own devices. There is no account system, no server, and no
> third party holding the data; a person has access because they have the file, and the file
> may be encrypted at rest.

What is explicitly still out: signing up, passwords held by anyone, a user directory, tenancy.
"Logged in securely" in the sense of a hosted login requires a backend, which costs money,
holds the household's financial data, and ends G6. The offline equivalent below delivers the
outcome without any of that.

### 4.2 Three separable pieces

**FR-13a — Whose is whose.** A `person` field on accounts, physical assets, liabilities and
budget records: a named person or `joint`. This alone is small and immediately useful — the
allocation engine already supports dimensions, so "by person" becomes a seventh dimension
beside Shariah and PIDM, and net worth gains a mine / theirs / household filter. Income and
spending settings move from one figure to one per person, which is what FR-11 needs.

**FR-13b — Both editing.** Covered by ADR 002: each device writes its own file in one shared
folder, and every device merges all the files it finds, per record, by `updatedAt`. No two
writers ever touch the same file, so the sync provider is never asked to resolve a conflict it
cannot understand. Genuine collisions are logged rather than dropped — the `conflictLog` list
is already in the schema and unused.

**FR-13c — Encryption at rest.** An optional passphrase that encrypts the data file and the
`localStorage` cache with Web Crypto (AES-GCM, key from PBKDF2). This answers SEC-6 and open
question Q5, unresolved since the original spec, and it is what makes a file in shared cloud
storage safe to leave there.

### 4.3 Requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-13.1 | A `person` on accounts, assets, liabilities and budgets; `joint` supported | Should |
| FR-13.2 | Net worth, allocation and CSP filterable by person and viewable household-wide | Should |
| FR-13.3 | Income and spending settings recorded per person | Must if FR-13.1 |
| FR-13.4 | Each device writes only its own file; every device merges all files in the folder | Must if FR-13b |
| FR-13.5 | Per-record last-write-wins merge on `updatedAt`, tie-broken by `deviceId` | Must if FR-13b |
| FR-13.6 | A losing version in a genuine collision is retained in `conflictLog`, never dropped | Must if FR-13b |
| FR-13.7 | Tombstones merge by the same rule, so a delete on one device reaches the other | Must if FR-13b |
| FR-13.8 | A file whose newest stamp is ahead of the local clock is reported — clock skew corrupts LWW | Should |
| FR-13.9 | The merge states what it changed and from which device, and is undoable | Must if FR-13b |
| FR-13.10 | Optional passphrase encryption of the data file and the cache (SEC-6, Q5) | Should |
| FR-13.11 | A device that has never merged shows its own data, not a blank state | Must if FR-13b |

### 4.4 The honest limits of record-level merge

Two people editing **different fields of the same record** at the same time will lose one
field, not both records. Field-level merge is possible and roughly triples the complexity;
record-level with a conflict log is the right first version, and the log means nothing is
actually lost — only demoted.

Clock skew between devices is the other genuine failure: last-write-wins is only as good as
the clocks. FR-13.8 reports it rather than silently picking the wrong winner.

Neither of these is a reason to avoid the design. Both are reasons to say so on screen.

---

## 5. Sequence

| Order | Ships | Why here | Size |
|---|---|---|---|
| 1 | FR-13a — person dimension | Both other features need it; building either first means migrating twice | S |
| 2 | FR-11 — CSP, two bands measured, two typed | Immediate value, no dependencies once income is per person | S |
| 3 | FR-12.1–12.4 — categories, budgets, manual expenses | The budget works by hand before any import exists | M |
| 4 | **Statement spike** — one real PDF, one hour | Decides whether FR-12.5 is a day or a fortnight, before committing to it | XS |
| 5 | FR-12.5–12.8 — PDF import and rules | Only after the spike says which case the statements are | L |
| 6 | FR-11 completed — all four bands measured | Falls out of FR-12 with no further work | XS |
| 7 | FR-13c — encryption at rest | Moved ahead of the merge on 8 December 2026: the merge is what puts the file in a shared folder, so the file is encrypted before it goes there | M |
| 8 | FR-13b — the merge engine (ADR 002) | Highest risk to existing data; goes last, behind the most tests | L |
| 9 | FR-12.9 — rolling old months to totals | Needed before the store is under real pressure, not on the day it fails | S |

Step 4 is the one worth insisting on. Everything downstream of it is estimated on a guess
until a real statement has been opened.

---

## 6. Open questions

| # | Question | Blocks |
|---|---|---|
| Q6 | Which bank and card statements, and are they text or scanned? One real file answers it | FR-12.5 |
| Q7 | Who is the second person, and does their data live in the same file or their own? §4.2 assumes same household, one folder | FR-13b |
| Q8 | Retention window for transaction detail — 12 months, 24, or until the file gets large? | FR-12.9 |
| Q9 | Should the CSP use a rolling 3-month average rather than a single month? One holiday makes a single month meaningless | FR-11.1 |
| Q10 | Does the Receipts Tracker keep receipt capture, or is it folded in here eventually? | NG1 (v2) |
