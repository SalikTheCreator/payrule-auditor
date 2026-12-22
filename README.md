# WFM Pay-Rule & Timecard Auditor

A browser-local Workforce Management (WFM) timecard and pay-rule auditor. Load synthetic demo punches or import a UKG Dataview-style CSV, then evaluate 7-minute and 15-minute punch rounding, auto-meal deductions, anti-pyramiding daily and weekly overtime, Sunday differential, and pre-payroll anomaly flags. All calculation stays in the browser. A 25-test Node.js suite covers the pay-rule engine.

**Live demo:** [https://salikthecreator.github.io/payrule-auditor/](https://salikthecreator.github.io/payrule-auditor/)

**Repository:** [https://github.com/SalikTheCreator/payrule-auditor](https://github.com/SalikTheCreator/payrule-auditor)

> **Portfolio Context & Data Notice:** Built by Salik Ali as a self-directed portfolio project inspired by nearly 5 years of enterprise UKG Pro WFM product support and timecard troubleshooting experience (not proprietary employer configuration or payroll ownership). All company names (*Midwest Harbor Logistics*), associates, pay rates, and punches are **100% synthetic**.

## What It Models

- **Configurable Punch Rounding:** Toggle between **Off** (exact minute), **7-Minute Rule** (FLSA 15-minute quarter-hour grid: `:00–:07` down, `:08–:14` up), and **15-Minute Rule** (30-minute half-hour grid).
- **Auto-Meal Deduct:** Automatically deducts 30 minutes on shifts of 6.0+ hours when no meal punch is recorded, and automatically **cancels** the deduction when an associate punches out and back in for a meal.
- **Anti-Pyramiding Overtime Buckets:** Switch between **Weekly >40h Only** and **Daily >8h & Weekly >40h**. Daily OT hours are excluded from the weekly regular accumulator so hours already paid at 1.5x stay out of the 40-hour weekly threshold.
- **Sunday Shift Differential:** Optional `+$2.00/hr` Sunday premium tracked in its own hours and pay bucket.
- **Pre-Payroll Anomaly Detection:** Flags **Missed IN/OUT Punches** (excluded from paid hours until corrected), **Long Shifts (>12h)**, **Unscheduled Short Punches (<1h)**, and **Unapproved Overtime**.
- **Smart CSV Importer:** Upload a UKG Dataview-style timecard export. The Column Mapper auto-detects common headers, shows a 3-row preview, and keeps the file in the browser.
- **CSV Upload & Payroll Audit Export:** Upload your own synthetic timecard CSV or export the evaluated associate audit summary to CSV.
- **25 Unit Tests:** Rounding boundaries, meal rules, overtime anti-pyramiding, Sunday differential, anomaly flags, and the CSV importer.

## How to Import & Use (for WFM / Payroll analysts)

The app opens with a built-in **"How to Import & Use This App"** panel at the top:

1. **Get a timecard CSV.** Export a timecard / punch CSV from your WFM system, or click **Download Sample CSV** to try a practice file (synthetic data, common export column names such as `Person Number`, `Work Date`, `In Punch`, `Out Punch`).
2. **Click Upload CSV and confirm the columns.** A **Column Mapper** opens with the columns auto-detected and a 3-row preview. Fix any dropdown if needed, then click **Import & Audit Timecards**. Everything runs **100% locally in your browser**; the file stays on your machine.
3. **Set your Pay Rules.** Toggle Punch Rounding, Auto-Meal Deduct, Daily/Weekly Overtime, and the Sunday Differential to preview totals in real time.
4. **Review and export.** Filter by **Has Anomalies**, click any associate row to compare raw vs. rounded punches, then click **Export Payroll Audit CSV**. Use **Reset to Demo Data** to return to the 11 built-in synthetic associates.

### Column names the importer recognizes (case-insensitive)

| App field | Recognized header names |
| --- | --- |
| Employee ID | `employee_id`, `person_number`, `emp_id`, `id`, `badge` |
| Employee Name | `employee_name`, `name`, `full_name`, `associate`, `person_name` |
| Department (optional) | `department`, `dept`, `home_department`, `org`, `cost_center` |
| Work Date | `date`, `work_date`, `shift_date`, `apply_date`, `punch_date` |
| In Punch | `in_punch`, `punch_in`, `in_time`, `start_time`, `clock_in` |
| Out Punch | `out_punch`, `punch_out`, `out_time`, `end_time`, `clock_out` |
| Meal Out / Meal In (optional) | `meal_out`, `lunch_out`, `break_out` / `meal_in`, `lunch_in`, `break_in` |

Dates may be `2026-12-14` or `12/14/2026`; times may be 24-hour (`08:06`), with seconds (`08:06:45`), AM/PM (`8:06 AM`), or a full date-time. If a file has no Hourly Rate column, hours are still correct but Estimated Gross shows $0.00. If it has no OT Approved column, overtime is treated as approved; if it has no Scheduled Hours column, the "Unscheduled Short Punch" check is skipped.

## Project Structure

```text
payrule-auditor/
├── index.html                   # Zero-build static web app
├── styles.css                   # Clean responsive enterprise table UI
├── payrule-engine.js            # Pure UMD Pay-Rule & anomaly engine (browser + Node)
├── app.js                       # UI controller, quick-start guide, CSV Column Mapper, filters, export
├── data/
│   └── sample-timecards.csv     # 11 synthetic associates across 1 pay week
├── tests/
│   └── payrule-engine.test.js   # Automated Node.js unit test suite (25 tests)
├── HOW-IT-WORKS.md              # Plain-English walkthrough of the math & architecture
├── LICENSE                      # MIT License
└── README.md
```

## Quick Start

### Clone the repository

```bash
git clone https://github.com/SalikTheCreator/payrule-auditor.git
cd payrule-auditor
```

### Run the Automated Unit Tests
Requires Node.js 16+ (zero `npm install` needed):

```bash
node tests/payrule-engine.test.js
```

### Run Locally in the Browser
Serve the folder with any static server so `fetch("data/sample-timecards.csv")` works:

```bash
python3 -m http.server 8000
# Open http://localhost:8000
```

### GitHub Pages
The live interactive demo is published at [https://salikthecreator.github.io/payrule-auditor/](https://salikthecreator.github.io/payrule-auditor/).

To publish from this repository: **Settings → Pages → Deploy from a branch**, then select `main` and `/ (root)`.

## License

MIT © 2026 Salik Ali. See [LICENSE](LICENSE).
