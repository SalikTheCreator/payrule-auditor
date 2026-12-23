/**
 * Automated Unit Tests for WFM Pay-Rule & Timecard Anomaly Engine
 * Run with: node tests/payrule-engine.test.js
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const engine = require("../payrule-engine.js");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.error("  FAIL  " + name);
    console.error("        " + err.message);
  }
}

console.log("\nRunning WFM Pay-Rule Engine Unit Tests...\n");

// --- 1. Time Parsing & Rounding ---
test("parseTimeToMinutes handles valid and blank times", () => {
  assert.strictEqual(engine.parseTimeToMinutes("08:00"), 480);
  assert.strictEqual(engine.parseTimeToMinutes("16:30"), 990);
  assert.strictEqual(engine.parseTimeToMinutes(""), null);
  assert.strictEqual(engine.parseTimeToMinutes("25:00"), null);
});

test("7-Minute Rule (15-min grid): 08:06 & 08:07 round DOWN to 08:00; 08:08 rounds UP to 08:15", () => {
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(486, "7min")), "08:00");
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(487, "7min")), "08:00");
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(488, "7min")), "08:15");
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(473, "7min")), "08:00"); // 07:53 -> 08:00
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(472, "7min")), "07:45"); // 07:52 -> 07:45
});

test("15-Minute Rule (30-min grid): 08:14 rounds DOWN to 08:00; 08:15 rounds UP to 08:30", () => {
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(494, "15min")), "08:00");
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(495, "15min")), "08:30");
});

test("Rounding Off preserves exact minutes", () => {
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(487, "off")), "08:07");
  assert.strictEqual(engine.formatMinutesToTime(engine.roundPunchMinutes(488, "off")), "08:08");
});

// --- 2. Auto-Meal Deduct ---
test("Auto-Meal Deduct applies 30 min on 7.0h shift with NO meal punch", () => {
  const res = engine.evaluateShift(
    { shift_date: "2026-12-14", day_of_week: "Mon", scheduled_hours: 7, in_time: "08:00", out_time: "15:00", meal_out: "", meal_in: "" },
    { roundingMode: "off", autoMealDeduct: true }
  );
  assert.strictEqual(res.autoMealApplied, true);
  assert.strictEqual(res.autoMealDeductMinutes, 30);
  assert.strictEqual(res.workedHours, 6.5);
});

test("Auto-Meal Deduct is CANCELLED when associate records a meal punch", () => {
  const res = engine.evaluateShift(
    { shift_date: "2026-12-14", day_of_week: "Mon", scheduled_hours: 7, in_time: "08:00", out_time: "15:30", meal_out: "11:30", meal_in: "12:00" },
    { roundingMode: "off", autoMealDeduct: true }
  );
  assert.strictEqual(res.autoMealApplied, false);
  assert.strictEqual(res.autoMealCancelledByPunch, true);
  assert.strictEqual(res.workedHours, 7.0);
});

test("Auto-Meal Deduct does NOT apply to shifts under 6.0 hours", () => {
  const res = engine.evaluateShift(
    { shift_date: "2026-12-17", day_of_week: "Thu", scheduled_hours: 5.5, in_time: "08:00", out_time: "13:30", meal_out: "", meal_in: "" },
    { roundingMode: "off", autoMealDeduct: true }
  );
  assert.strictEqual(res.autoMealApplied, false);
  assert.strictEqual(res.workedHours, 5.5);
});

// --- 3. Overtime Anti-Pyramiding (Daily >8h & Weekly >40h) ---
test("Daily >8h OT triggers on 4x9.5h (38h total) ONLY when Daily+Weekly rule is selected", () => {
  const shifts = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"].map((d) => ({
    employee_id: "E1", employee_name: "Test", department: "Ops", hourly_rate: 20, ot_approved: true,
    shift_date: d, day_of_week: "Mon", scheduled_hours: 9.5, in_time: "07:00", out_time: "17:00", meal_out: "11:30", meal_in: "12:00",
  }));

  const weeklyOnly = engine.evaluatePayPeriod(shifts, { overtimeRule: "weekly_only" });
  assert.strictEqual(weeklyOnly.associates[0].regularHours, 38.0);
  assert.strictEqual(weeklyOnly.associates[0].totalOtHours, 0.0);

  const dailyAndWeekly = engine.evaluatePayPeriod(shifts, { overtimeRule: "daily_and_weekly" });
  assert.strictEqual(dailyAndWeekly.associates[0].regularHours, 32.0);
  assert.strictEqual(dailyAndWeekly.associates[0].dailyOtHours, 6.0);
  assert.strictEqual(dailyAndWeekly.associates[0].weeklyOtHours, 0.0);
  assert.strictEqual(dailyAndWeekly.associates[0].totalOtHours, 6.0);
});

test("Anti-pyramiding: 5x9h + 4h Sat (49h total) yields 40h Reg, 5h Daily OT, 4h Weekly OT (9h total, NOT 14h)", () => {
  const shifts = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((d) => ({
    employee_id: "E2", employee_name: "Test", department: "Dock", hourly_rate: 20, ot_approved: true,
    shift_date: d, day_of_week: "Mon", scheduled_hours: 9, in_time: "08:00", out_time: "17:30", meal_out: "12:00", meal_in: "12:30",
  }));
  shifts.push({
    employee_id: "E2", employee_name: "Test", department: "Dock", hourly_rate: 20, ot_approved: true,
    shift_date: "2026-12-19", day_of_week: "Sat", scheduled_hours: 4, in_time: "08:00", out_time: "12:00", meal_out: "", meal_in: "",
  });

  const res = engine.evaluatePayPeriod(shifts, { overtimeRule: "daily_and_weekly" });
  const emp = res.associates[0];
  assert.strictEqual(emp.regularHours, 40.0);
  assert.strictEqual(emp.dailyOtHours, 5.0);
  assert.strictEqual(emp.weeklyOtHours, 4.0);
  assert.strictEqual(emp.totalOtHours, 9.0);
});

// --- 4. Sunday Shift Differential ---
test("Sunday Shift Differential adds +$2.00/hr only on Sunday shifts when enabled", () => {
  const rows = [
    { employee_id: "E3", employee_name: "Sun", department: "Rec", hourly_rate: 20, ot_approved: false, shift_date: "2026-12-20", day_of_week: "Sun", scheduled_hours: 8, in_time: "08:00", out_time: "16:30", meal_out: "12:00", meal_in: "12:30" },
  ];
  const on = engine.evaluatePayPeriod(rows, { sundayDiffEnabled: true, sundayDiffRate: 2.0 });
  assert.strictEqual(on.associates[0].sundayDiffHours, 8.0);
  assert.strictEqual(on.associates[0].sundayDiffPay, 16.0);

  const off = engine.evaluatePayPeriod(rows, { sundayDiffEnabled: false });
  assert.strictEqual(off.associates[0].sundayDiffHours, 0.0);
  assert.strictEqual(off.associates[0].sundayDiffPay, 0.0);
});

// --- 5. Anomaly Detection ---
test("Missed OUT punch flags MISSED_PUNCH and excludes incomplete shift from paid hours", () => {
  const res = engine.evaluateShift(
    { shift_date: "2026-12-18", day_of_week: "Fri", scheduled_hours: 8, in_time: "08:02", out_time: "", meal_out: "", meal_in: "" },
    {}
  );
  assert.strictEqual(res.workedHours, 0);
  assert.strictEqual(res.anomalies.some((a) => a.code === "MISSED_PUNCH"), true);
});

test("Long shift (>12h) flags LONG_SHIFT anomaly", () => {
  const res = engine.evaluateShift(
    { shift_date: "2026-12-20", day_of_week: "Sun", scheduled_hours: 8, in_time: "06:00", out_time: "19:30", meal_out: "12:00", meal_in: "12:30" },
    {}
  );
  assert.strictEqual(res.workedHours, 13.0);
  assert.strictEqual(res.anomalies.some((a) => a.code === "LONG_SHIFT"), true);
});

test("Unscheduled short punch (<1h when scheduled=0) flags UNSCHEDULED_SHORT_PUNCH", () => {
  const res = engine.evaluateShift(
    { shift_date: "2026-12-19", day_of_week: "Sat", scheduled_hours: 0, in_time: "10:00", out_time: "10:22", meal_out: "", meal_in: "" },
    { roundingMode: "off" }
  );
  assert.strictEqual(res.anomalies.some((a) => a.code === "UNSCHEDULED_SHORT_PUNCH"), true);
});

// --- 6. End-to-End CSV Integration & Export ---
test("Sample CSV parses 11 synthetic associates and exports valid audit CSV", () => {
  const csvPath = path.join(__dirname, "..", "data", "sample-timecards.csv");
  const csvText = fs.readFileSync(csvPath, "utf8");
  const rows = engine.parseCSV(csvText);
  const result = engine.evaluatePayPeriod(rows, engine.DEFAULT_RULES);

  assert.strictEqual(result.summary.totalAssociates, 11);
  assert.strictEqual(result.summary.autoMealDeductsApplied, 2); // Elena + Chloe
  assert.ok(result.summary.openAnomaliesCount >= 5);

  const exported = engine.exportAuditCSV(result);
  const lines = exported.trim().split("\n");
  assert.strictEqual(lines.length, 12); // header + 11 associates
});


// --- 7. Smart CSV Importer: header aliases, column mapping, date/time cleanup ---
test("normalizeHeader ignores case, spaces, underscores and punctuation", () => {
  assert.strictEqual(engine.normalizeHeader("Person Number"), "personnumber");
  assert.strictEqual(engine.normalizeHeader("PERSON_NUMBER"), "personnumber");
  assert.strictEqual(engine.normalizeHeader("\uFEFFIn-Punch"), "inpunch");
});

test("Auto-detects WFM Dataview-style header aliases (case-insensitive)", () => {
  const headers = ["Person Number", "Full Name", "Home Department", "Apply Date", "Punch In", "Punch Out", "Lunch Out", "Lunch In"];
  const d = engine.detectColumnMapping(headers);
  assert.strictEqual(d.mapping.employee_id, 0);
  assert.strictEqual(d.mapping.employee_name, 1);
  assert.strictEqual(d.mapping.department, 2);
  assert.strictEqual(d.mapping.shift_date, 3);
  assert.strictEqual(d.mapping.in_time, 4);
  assert.strictEqual(d.mapping.out_time, 5);
  assert.strictEqual(d.mapping.meal_out, 6);
  assert.strictEqual(d.mapping.meal_in, 7);
  assert.deepStrictEqual(engine.validateMapping(d.mapping), []);
});

test("Auto-detects the other listed aliases (emp_id/badge, associate, clock_in/clock_out, break_out/break_in)", () => {
  const a = engine.detectColumnMapping(["Badge", "Associate", "Cost Center", "Punch Date", "Clock In", "Clock Out", "Break Out", "Break In"]);
  assert.deepStrictEqual(
    [a.mapping.employee_id, a.mapping.employee_name, a.mapping.department, a.mapping.shift_date, a.mapping.in_time, a.mapping.out_time, a.mapping.meal_out, a.mapping.meal_in],
    [0, 1, 2, 3, 4, 5, 6, 7]
  );
  const b = engine.detectColumnMapping(["emp_id", "person_name", "org", "date", "start_time", "end_time"]);
  assert.deepStrictEqual(
    [b.mapping.employee_id, b.mapping.employee_name, b.mapping.department, b.mapping.shift_date, b.mapping.in_time, b.mapping.out_time],
    [0, 1, 2, 3, 4, 5]
  );
});

test("Built-in demo CSV headers still map to the original columns", () => {
  const csvText = fs.readFileSync(path.join(__dirname, "..", "data", "sample-timecards.csv"), "utf8");
  const res = engine.importCsv(csvText);
  assert.deepStrictEqual(res.missing, []);
  assert.strictEqual(res.rows.length, 53);
  assert.strictEqual(engine.evaluatePayPeriod(res.rows, engine.DEFAULT_RULES).summary.totalAssociates, 11);
});

test("validateMapping reports missing required columns", () => {
  const d = engine.detectColumnMapping(["Notes", "Amount"]);
  const missing = engine.validateMapping(d.mapping);
  assert.ok(missing.includes("Work Date"));
  assert.ok(missing.includes("In Punch"));
  assert.ok(missing.includes("Out Punch"));
  assert.ok(missing.includes("Employee ID or Employee Name"));
});

test("normalizeTime handles AM/PM, seconds, and full date-times", () => {
  assert.strictEqual(engine.normalizeTime("8:06 AM"), "08:06");
  assert.strictEqual(engine.normalizeTime("4:30 PM"), "16:30");
  assert.strictEqual(engine.normalizeTime("12:15 AM"), "00:15");
  assert.strictEqual(engine.normalizeTime("12:15 PM"), "12:15");
  assert.strictEqual(engine.normalizeTime("08:06:45"), "08:06");
  assert.strictEqual(engine.normalizeTime("12/14/2026 8:06 AM"), "08:06");
  assert.strictEqual(engine.normalizeTime(""), "");
});

test("normalizeDate handles ISO and US dates; day of week is derived", () => {
  assert.strictEqual(engine.normalizeDate("2026-12-14"), "2026-12-14");
  assert.strictEqual(engine.normalizeDate("12/14/2026"), "2026-12-14");
  assert.strictEqual(engine.normalizeDate("1/5/2026 8:00"), "2026-01-05");
  assert.strictEqual(engine.dayOfWeekFromIso("2026-12-20"), "Sun");
  assert.strictEqual(engine.dayOfWeekFromIso("2026-12-14"), "Mon");
});

test("Download Sample CSV template imports cleanly with AM/PM times and US dates", () => {
  const res = engine.importCsv(engine.SAMPLE_TEMPLATE_CSV);
  assert.deepStrictEqual(res.missing, []);
  assert.strictEqual(res.rows.length, 10);
  assert.strictEqual(res.skipped, 0);
  assert.strictEqual(res.rows[1].in_time, "08:06");
  assert.strictEqual(res.rows[0].out_time, "16:30");
  assert.strictEqual(res.rows[0].shift_date, "2026-12-14");
  const ev = engine.evaluatePayPeriod(res.rows, engine.DEFAULT_RULES);
  assert.strictEqual(ev.summary.totalAssociates, 3);
  const sam = ev.associates.find((a) => a.employee_name === "Sam Okafor");
  assert.ok(sam.anomalies.some((x) => x.code === "MISSED_PUNCH"));
  assert.ok(sam.anomalies.some((x) => x.code === "LONG_SHIFT"));
  assert.strictEqual(sam.sundayDiffHours, 13);
});

test("Missing optional columns get safe defaults (no false Unscheduled / Unapproved OT flags)", () => {
  const csv = "Name,Date,Clock In,Clock Out\nRiley Chen,12/19/2026,10:00,10:22\n";
  const res = engine.importCsv(csv);
  assert.strictEqual(res.rows.length, 1);
  assert.strictEqual(res.rows[0].employee_id, "Riley Chen");
  const ev = engine.evaluatePayPeriod(res.rows, engine.DEFAULT_RULES);
  assert.strictEqual(ev.associates[0].anomalies.some((x) => x.code === "UNSCHEDULED_SHORT_PUNCH"), false);
});

test("Manual mapping override fixes a column the auto-detector could not guess", () => {
  const csv = "Worker,Shift,Arrived,Left\nEMP-9,2026-12-14,08:00,16:30\n";
  const auto = engine.importCsv(csv);
  assert.ok(auto.missing.length > 0);
  const fixed = engine.importCsv(csv, { employee_id: 0, shift_date: 1, in_time: 2, out_time: 3 });
  assert.deepStrictEqual(fixed.missing, []);
  assert.strictEqual(fixed.rows[0].in_time, "08:00");
});

test("Rows with an unreadable Work Date are skipped and reported", () => {
  const csv = "employee_id,shift_date,in_time,out_time\nE1,not a date,08:00,16:00\nE1,2026-12-15,08:00,16:00\n";
  const res = engine.importCsv(csv);
  assert.strictEqual(res.rows.length, 1);
  assert.strictEqual(res.skipped, 1);
  assert.ok(res.warnings.length >= 1);
});

console.log("\nSummary: " + passed + " passed, " + failed + " failed.\n");
if (failed > 0) process.exit(1);
