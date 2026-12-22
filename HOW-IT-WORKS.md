# How It Works — Learn WFM Pay Rules by Coding Them

This walkthrough explains every piece of [`SalikTheCreator/payrule-auditor`](https://github.com/SalikTheCreator/payrule-auditor) in plain English so you can explain it confidently in a UKG, HRIS, Payroll Systems, or IT Support interview.

Live demo: [https://salikthecreator.github.io/payrule-auditor/](https://salikthecreator.github.io/payrule-auditor/)

---

## 1. Why the Engine Is Separate from the UI (`payrule-engine.js`)

Instead of mixing payroll math with HTML button clicks, all calculation logic lives in a single pure file: `payrule-engine.js`.
- It has **zero dependencies** and uses a small UMD wrapper at the top so the exact same file works in a web browser (`window.PayRuleEngine`) AND in Node.js (`require("../payrule-engine.js")`).
- That lets `tests/payrule-engine.test.js` verify every rounding boundary, meal rule, and overtime edge case automatically in milliseconds.

---

## 2. How Punch Rounding Math Works

We convert `"HH:MM"` into **minutes since midnight** (for example, `08:07` = `8 * 60 + 7 = 487`). Working in integer minutes avoids messy clock arithmetic.

### The 7-Minute Rule (15-Minute Quarter-Hour Grid)
```js
const rem = minutes % 15;
return rem <= 7 ? minutes - rem : minutes + (15 - rem);
```
- `08:07` → `487 % 15 = 7` (`<= 7`) → `487 - 7 = 480` → **`08:00`**
- `08:08` → `488 % 15 = 8` (`> 7`) → `488 + 7 = 495` → **`08:15`**

### The 15-Minute Rule (30-Minute Half-Hour Grid)
```js
const rem = minutes % 30;
return rem <= 14 ? minutes - rem : minutes + (30 - rem);
```
- `08:14` → rounds down to **`08:00`**
- `08:15` → rounds up to **`08:30`**

---

## 3. Auto-Meal Deduct (and Why Meal Punches Cancel It)

In enterprise WFM systems like UKG Pro WFM, a shift rule can automatically deduct 30 minutes when an hourly associate works 6.0+ hours without clocking out for lunch:
1. First we calculate `preDeductMinutes = roundedSpan - mealPunchMinutes`.
2. If `autoMealDeduct` is ON and `preDeductMinutes >= 360` (6.0 hours):
   - If the associate **has** a `meal_out` + `meal_in` punch, the auto-deduct is **cancelled** (you never deduct lunch twice!).
   - If there is **no** meal punch, 30 minutes are deducted automatically.

Compare **Elena Vasquez** (7.0h shift, no meal punch → 6.50h paid) with **Marcus Jenkins** (7.0h shift with a 30m meal punch → 7.00h paid, auto-deduct cancelled).

---

## 4. Daily vs. Weekly Overtime Without Double-Counting (Anti-Pyramiding)

This is one of the most common interview questions in payroll & WFM systems:
> *"If someone works five 9-hour days (45 hours total) under a Daily >8h AND Weekly >40h rule, how many OT hours do they get?"*

The right answer is **5.0 OT hours, NOT 10.0**. Here is how `evaluatePayPeriod` guarantees that:
1. **Pass 1 (Daily OT):** Each shift splits into `regularCandidate = min(workedHours, 8)` and `dailyOt = max(0, workedHours - 8)`. On a 9-hour shift, `regularCandidate = 8h` and `dailyOt = 1h`.
2. **Pass 2 (Weekly >40h OT):** We add **only `regularCandidate`** into `runningRegular`. After five 9-hour shifts, `runningRegular` is `5 × 8 = 40.0h`, so Weekly OT is `0h` and Daily OT is `5h`.
3. If the associate then works a **4-hour Saturday shift** (see **Jordan Reyes**), `runningRegular` is already at `40.0h`, so all `4.0h` become Weekly OT → **40.0h Regular, 5.0h Daily OT, 4.0h Weekly OT (9.0h total OT)**.

---

## 5. Pre-Payroll Anomaly Detection

Before payroll signs off timecards, WFM analysts run a Hyperfind/Dataview audit for four classic exceptions:
- **Missed Punch (`MISSED_PUNCH`):** Missing IN or OUT punch. Paid hours stay `0.00` until a supervisor edits the timecard.
- **Long Shift (`LONG_SHIFT`):** Paid hours > 12.0 in a single shift (often a forgotten clock-out or fatigue/compliance alert).
- **Unscheduled Short Punch (`UNSCHEDULED_SHORT_PUNCH`):** Under 1.0 hour worked when `scheduled_hours === 0` (common accidental clock-in).
- **Unapproved Overtime (`UNAPPROVED_OT`):** Associate accrued OT hours without `ot_approved = true`.

---

## 7. How the Smart CSV Importer & Column Mapper Work

Real WFM exports rarely use the exact column names our demo file uses. One export might say `Person Number`, another `Badge`, another `emp_id`. The importer solves this in three small steps, all inside `payrule-engine.js` so the unit tests can check them:

1. **`normalizeHeader`** makes header matching forgiving: it lower-cases the text and removes spaces, underscores, dashes and punctuation. So `"Person Number"`, `"person_number"` and `"PERSON-NUMBER"` all become `"personnumber"`.
2. **`detectColumnMapping`** walks the list of known aliases in `IMPORT_FIELDS` for each app field and picks the first column whose normalized header matches. Each column is used only once. The result is a *mapping*: app field → column number (or -1 if not found).
3. **The Column Mapper panel** (`app.js`) shows one dropdown per field, pre-filled with that mapping, plus a 3-row preview of the data *after* mapping and cleanup. The user confirms or changes a dropdown, then clicks **Import & Audit Timecards**. Nothing changes on screen until they confirm.

**`applyColumnMapping`** then converts each row:
- **Dates:** `normalizeDate` accepts `2026-12-14` and `12/14/2026`. The day of week is worked out from the date, so a Sunday Differential still works even if the file has no day column.
- **Times:** `normalizeTime` accepts `08:06`, `8:06:45`, `8:06 AM`, `4:30 PM` and full date-times, and converts them to 24-hour `HH:MM`. `12:15 AM` → `00:15`, `12:15 PM` → `12:15`.
- **Missing optional columns get safe defaults:** no Hourly Rate → $0.00 (hours unaffected); no OT Approved → overtime treated as approved (no flood of "Unapproved OT"); no Scheduled Hours → the "Unscheduled Short Punch" check is skipped.
- Rows whose Work Date can't be read are skipped and reported in the status line.

**Privacy:** the browser reads the file with `FileReader` and keeps it in memory. There is no server upload, which is why the quick-start panel can honestly say "zero data leaves your computer."

### Quick-start workflow built into the app
The collapsible **"How to Import & Use This App"** panel at the top of the page walks a non-technical user through: export (or Download Sample CSV) → Upload CSV + confirm the Column Mapper → toggle Pay Rules → filter anomalies, expand rows, Export Payroll Audit CSV.

---

## 8. Publish to GitHub Pages in 5 Minutes

1. Clone the public GitHub repo: `git clone https://github.com/SalikTheCreator/payrule-auditor.git`.
2. Upload all files from this folder (or push with `git add . && git commit -m "Initial WFM pay-rule auditor" && git push`).
3. Go to **Settings → Pages**.
4. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/ (root)`, and click **Save**.
5. Within 1–2 minutes the live interactive demo is public at [https://salikthecreator.github.io/payrule-auditor/](https://salikthecreator.github.io/payrule-auditor/).
