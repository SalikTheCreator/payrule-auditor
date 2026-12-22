/**
 * WFM Pay-Rule & Timecard Anomaly Engine
 * ======================================
 * Pure, zero-dependency calculation engine that models enterprise Workforce
 * Management (WFM) Pay Rule logic and pre-payroll timecard anomaly detection.
 *
 * Works both in the browser (attaches to window.PayRuleEngine) and in Node.js
 * (module.exports) so the exact same code powers the interactive UI and the
 * automated unit test suite.
 *
 * All sample data is 100% synthetic (fictional Midwest Harbor Logistics).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PayRuleEngine = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** Default Pay-Rule configuration (mirrors a typical hourly WFM pay rule). */
  const DEFAULT_RULES = Object.freeze({
    /** "off" | "7min" (quarter-hour 7/8 split) | "15min" (half-hour 15/15 split) */
    roundingMode: "7min",
    /** Deduct 30 min automatically on shifts >= 6.0 hrs when no meal punch exists */
    autoMealDeduct: true,
    autoMealThresholdMinutes: 360, // 6.0 hours
    autoMealMinutes: 30,
    /** "weekly_only" (>40h/wk) | "daily_and_weekly" (>8h/day AND >40h/wk, no double-count) */
    overtimeRule: "daily_and_weekly",
    dailyOtThresholdHours: 8.0,
    weeklyOtThresholdHours: 40.0,
    otMultiplier: 1.5,
    /** Extra hourly premium for hours worked on Sunday */
    sundayDiffEnabled: true,
    sundayDiffRate: 2.0,
    /** Anomaly thresholds */
    longShiftThresholdHours: 12.0,
    shortUnscheduledThresholdHours: 1.0,
  });

  /** Round a number cleanly to 2 decimal places to prevent floating-point noise. */
  function round2(num) {
    return Math.round((num + Number.EPSILON) * 100) / 100;
  }

  /**
   * Parse "HH:MM" (24-hour) into minutes since midnight (0..1439).
   * Returns null if blank or invalid.
   */
  function parseTimeToMinutes(str) {
    if (str == null) return null;
    const trimmed = String(str).trim();
    if (!trimmed) return null;
    const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
    if (!match) return null;
    const hours = parseInt(match[1], 10);
    const mins = parseInt(match[2], 10);
    if (hours < 0 || hours > 23 || mins < 0 || mins > 59) return null;
    return hours * 60 + mins;
  }

  /** Format minutes since midnight back to "HH:MM" (wraps cleanly past 24:00). */
  function formatMinutesToTime(totalMinutes) {
    if (totalMinutes == null || Number.isNaN(totalMinutes)) return "—";
    const normalized = ((totalMinutes % 1440) + 1440) % 1440;
    const hh = String(Math.floor(normalized / 60)).padStart(2, "0");
    const mm = String(normalized % 60).padStart(2, "0");
    return hh + ":" + mm;
  }

  /**
   * Apply WFM punch rounding to a timestamp in minutes since midnight.
   *
   * - "off":   Exact punch minute (no rounding).
   * - "7min":  FLSA 7-minute rule (15-minute quarter-hour grid).
   *            Remainder 0..7 rounds DOWN to the quarter-hour; 8..14 rounds UP.
   *            Example: 08:07 -> 08:00, 08:08 -> 08:15.
   * - "15min": 15-minute split (30-minute half-hour grid).
   *            Remainder 0..14 rounds DOWN to the half-hour; 15..29 rounds UP.
   *            Example: 08:14 -> 08:00, 08:15 -> 08:30.
   */
  function roundPunchMinutes(minutes, mode) {
    if (minutes == null) return null;
    if (mode === "7min") {
      const rem = minutes % 15;
      return rem <= 7 ? minutes - rem : minutes + (15 - rem);
    }
    if (mode === "15min") {
      const rem = minutes % 30;
      return rem <= 14 ? minutes - rem : minutes + (30 - rem);
    }
    return minutes; // "off"
  }

  /**
   * Parse a CSV string into an array of normalized shift objects.
   * Handles quoted cells containing commas and ignores blank lines.
   */
  function parseCSV(csvText) {
    const lines = String(csvText || "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .filter((line) => line.trim().length > 0);

    if (lines.length < 2) return [];

    function splitCsvLine(line) {
      const cells = [];
      let current = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            current += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === "," && !inQuotes) {
          cells.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      cells.push(current.trim());
      return cells;
    }

    const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
    const rows = [];

    for (let i = 1; i < lines.length; i++) {
      const cols = splitCsvLine(lines[i]);
      const obj = {};
      headers.forEach((header, idx) => {
        obj[header] = cols[idx] !== undefined ? cols[idx] : "";
      });
      rows.push({
        employee_id: obj.employee_id || "EMP-UNKNOWN",
        employee_name: obj.employee_name || "Unknown Associate",
        department: obj.department || "General",
        hourly_rate: parseFloat(obj.hourly_rate) || 0,
        ot_approved: String(obj.ot_approved).toLowerCase() === "true",
        shift_date: obj.shift_date || "",
        day_of_week: obj.day_of_week || "",
        scheduled_hours: parseFloat(obj.scheduled_hours) || 0,
        in_time: obj.in_time || "",
        out_time: obj.out_time || "",
        meal_out: obj.meal_out || "",
        meal_in: obj.meal_in || "",
        notes: obj.notes || "",
      });
    }
    return rows;
  }

  /**
   * Evaluate a single shift: punch rounding, meal punches, auto-meal deduct,
   * Sunday differential eligibility, and shift-level anomalies.
   */
  function evaluateShift(shift, userRules) {
    const rules = Object.assign({}, DEFAULT_RULES, userRules || {});
    const rawIn = parseTimeToMinutes(shift.in_time);
    const rawOut = parseTimeToMinutes(shift.out_time);
    const mealOut = parseTimeToMinutes(shift.meal_out);
    const mealIn = parseTimeToMinutes(shift.meal_in);
    const anomalies = [];

    // Check for missed IN or OUT punch (blocks shift hours until supervisor edits)
    if (rawIn === null || rawOut === null) {
      anomalies.push({
        code: "MISSED_PUNCH",
        label: rawOut === null ? "Missed OUT Punch" : "Missed IN Punch",
        severity: "critical",
        detail:
          rawOut === null
            ? "Clocked in at " + (shift.in_time || "—") + " with no OUT punch."
            : "Clocked out at " + (shift.out_time || "—") + " with no IN punch.",
      });
      return {
        shift_date: shift.shift_date,
        day_of_week: shift.day_of_week,
        scheduled_hours: shift.scheduled_hours,
        rawIn: shift.in_time || "—",
        rawOut: shift.out_time || "—",
        roundedIn: rawIn !== null ? formatMinutesToTime(roundPunchMinutes(rawIn, rules.roundingMode)) : "—",
        roundedOut: rawOut !== null ? formatMinutesToTime(roundPunchMinutes(rawOut, rules.roundingMode)) : "—",
        roundingDeltaMinutes: 0,
        hasMealPunch: false,
        mealPunchMinutes: 0,
        autoMealApplied: false,
        autoMealCancelledByPunch: false,
        autoMealDeductMinutes: 0,
        workedHours: 0,
        regularHours: 0,
        dailyOtHours: 0,
        weeklyOtHours: 0,
        totalOtHours: 0,
        sundayDiffHours: 0,
        anomalies: anomalies,
        notes: shift.notes || "",
      };
    }

    const roundedIn = roundPunchMinutes(rawIn, rules.roundingMode);
    const roundedOut = roundPunchMinutes(rawOut, rules.roundingMode);

    // Handle overnight shifts where OUT time is past midnight
    const rawSpan = rawOut >= rawIn ? rawOut - rawIn : rawOut + 1440 - rawIn;
    const roundedSpan = roundedOut >= roundedIn ? roundedOut - roundedIn : roundedOut + 1440 - roundedIn;
    const roundingDeltaMinutes = roundedSpan - rawSpan;

    // Calculate punched meal break (if both meal_out and meal_in are present)
    const hasMealPunch = mealOut !== null && mealIn !== null;
    const mealPunchMinutes = hasMealPunch
      ? mealIn >= mealOut
        ? mealIn - mealOut
        : mealIn + 1440 - mealOut
      : 0;

    // Net minutes before auto-meal deduct
    const preDeductMinutes = Math.max(0, roundedSpan - mealPunchMinutes);

    // Auto-Meal Deduct rule: deduct 30 min if shift >= 6.0 hrs AND no meal punch was recorded
    let autoMealApplied = false;
    let autoMealCancelledByPunch = false;
    let autoMealDeductMinutes = 0;

    if (rules.autoMealDeduct && preDeductMinutes >= rules.autoMealThresholdMinutes) {
      if (hasMealPunch) {
        autoMealCancelledByPunch = true;
      } else {
        autoMealApplied = true;
        autoMealDeductMinutes = rules.autoMealMinutes;
      }
    }

    const paidMinutes = Math.max(0, preDeductMinutes - autoMealDeductMinutes);
    const workedHours = round2(paidMinutes / 60);

    // Shift-level anomaly: Long Shift (> 12 hours)
    if (workedHours > rules.longShiftThresholdHours) {
      anomalies.push({
        code: "LONG_SHIFT",
        label: "Long Shift (>12h)",
        severity: "warning",
        detail: workedHours.toFixed(2) + " paid hrs in a single shift (threshold: " + rules.longShiftThresholdHours + "h).",
      });
    }

    // Shift-level anomaly: Unscheduled short punch (< 1 hr when scheduled_hours == 0)
    if (shift.scheduled_hours === 0 && workedHours > 0 && workedHours < rules.shortUnscheduledThresholdHours) {
      anomalies.push({
        code: "UNSCHEDULED_SHORT_PUNCH",
        label: "Unscheduled Short Punch",
        severity: "warning",
        detail: Math.round(paidMinutes) + " min unscheduled punch — verify accidental clock-in.",
      });
    }

    // Sunday shift differential eligibility
    const isSunday = String(shift.day_of_week).trim().toLowerCase().startsWith("sun");
    const sundayDiffHours = rules.sundayDiffEnabled && isSunday ? workedHours : 0;

    return {
      shift_date: shift.shift_date,
      day_of_week: shift.day_of_week,
      scheduled_hours: shift.scheduled_hours,
      rawIn: shift.in_time,
      rawOut: shift.out_time,
      roundedIn: formatMinutesToTime(roundedIn),
      roundedOut: formatMinutesToTime(roundedOut),
      roundingDeltaMinutes: roundingDeltaMinutes,
      hasMealPunch: hasMealPunch,
      mealPunchMinutes: mealPunchMinutes,
      autoMealApplied: autoMealApplied,
      autoMealCancelledByPunch: autoMealCancelledByPunch,
      autoMealDeductMinutes: autoMealDeductMinutes,
      workedHours: workedHours,
      regularHours: 0,
      dailyOtHours: 0,
      weeklyOtHours: 0,
      totalOtHours: 0,
      sundayDiffHours: sundayDiffHours,
      anomalies: anomalies,
      notes: shift.notes || "",
    };
  }

  /**
   * Evaluate a full pay period across all associates.
   *
   * Anti-pyramiding (no double-counting) OT logic:
   *   Step 1: If Daily >8h OT is enabled, each shift splits into:
   *             regularCandidate = min(workedHours, 8)
   *             dailyOtHours     = max(0, workedHours - 8)
   *           Otherwise regularCandidate = workedHours and dailyOtHours = 0.
   *   Step 2: Weekly >40h OT accumulates ONLY regularCandidate hours across
   *           the pay week. Hours already paid as Daily OT never push a shift
   *           over 40h a second time.
   */
  function evaluatePayPeriod(rows, userRules) {
    const rules = Object.assign({}, DEFAULT_RULES, userRules || {});
    const grouped = new Map();

    (rows || []).forEach((row) => {
      const id = row.employee_id;
      if (!grouped.has(id)) {
        grouped.set(id, {
          employee_id: id,
          employee_name: row.employee_name,
          department: row.department,
          hourly_rate: row.hourly_rate,
          ot_approved: row.ot_approved,
          rawShifts: [],
        });
      }
      grouped.get(id).rawShifts.push(row);
    });

    const associates = [];

    grouped.forEach((emp) => {
      // Sort shifts chronologically so weekly OT triggers on the exact shift that crosses 40h
      const sorted = emp.rawShifts.slice().sort((a, b) => {
        const dateCmp = String(a.shift_date).localeCompare(String(b.shift_date));
        if (dateCmp !== 0) return dateCmp;
        return String(a.in_time).localeCompare(String(b.in_time));
      });

      let runningRegular = 0;
      let totalRegular = 0;
      let totalDailyOt = 0;
      let totalWeeklyOt = 0;
      let totalSundayDiffHours = 0;
      let autoMealDeductCount = 0;
      const associateAnomalies = [];

      const shifts = sorted.map((rawShift) => {
        const s = evaluateShift(rawShift, rules);

        // Step 1: Daily OT (>8h/day if enabled)
        let dailyOt = 0;
        let regularCandidate = s.workedHours;
        if (rules.overtimeRule === "daily_and_weekly" && s.workedHours > rules.dailyOtThresholdHours) {
          dailyOt = round2(s.workedHours - rules.dailyOtThresholdHours);
          regularCandidate = rules.dailyOtThresholdHours;
        }

        // Step 2: Weekly OT (>40h/week on regularCandidate ONLY — prevents double-counting)
        const roomBeforeWeeklyOt = Math.max(0, round2(rules.weeklyOtThresholdHours - runningRegular));
        const shiftRegular = round2(Math.min(regularCandidate, roomBeforeWeeklyOt));
        const shiftWeeklyOt = round2(Math.max(0, regularCandidate - roomBeforeWeeklyOt));
        runningRegular = round2(runningRegular + shiftRegular);

        s.regularHours = shiftRegular;
        s.dailyOtHours = dailyOt;
        s.weeklyOtHours = shiftWeeklyOt;
        s.totalOtHours = round2(dailyOt + shiftWeeklyOt);

        totalRegular = round2(totalRegular + shiftRegular);
        totalDailyOt = round2(totalDailyOt + dailyOt);
        totalWeeklyOt = round2(totalWeeklyOt + shiftWeeklyOt);
        totalSundayDiffHours = round2(totalSundayDiffHours + s.sundayDiffHours);
        if (s.autoMealApplied) autoMealDeductCount += 1;

        s.anomalies.forEach((a) => {
          associateAnomalies.push(Object.assign({ shift_date: s.shift_date }, a));
        });

        return s;
      });

      const totalOtHours = round2(totalDailyOt + totalWeeklyOt);
      const totalWorkedHours = round2(totalRegular + totalOtHours);

      // Associate-level anomaly: Unapproved OT
      if (totalOtHours > 0 && !emp.ot_approved) {
        associateAnomalies.push({
          code: "UNAPPROVED_OT",
          label: "Unapproved OT",
          severity: "warning",
          detail: totalOtHours.toFixed(2) + " OT hrs accrued without prior supervisor OT approval.",
        });
      }

      const regularPay = round2(totalRegular * emp.hourly_rate);
      const otPay = round2(totalOtHours * emp.hourly_rate * rules.otMultiplier);
      const sundayDiffPay = round2(totalSundayDiffHours * (rules.sundayDiffEnabled ? rules.sundayDiffRate : 0));
      const estimatedGrossPay = round2(regularPay + otPay + sundayDiffPay);

      associates.push({
        employee_id: emp.employee_id,
        employee_name: emp.employee_name,
        department: emp.department,
        hourly_rate: emp.hourly_rate,
        ot_approved: emp.ot_approved,
        shifts: shifts,
        regularHours: totalRegular,
        dailyOtHours: totalDailyOt,
        weeklyOtHours: totalWeeklyOt,
        totalOtHours: totalOtHours,
        totalWorkedHours: totalWorkedHours,
        sundayDiffHours: totalSundayDiffHours,
        autoMealDeductCount: autoMealDeductCount,
        regularPay: regularPay,
        otPay: otPay,
        sundayDiffPay: sundayDiffPay,
        estimatedGrossPay: estimatedGrossPay,
        anomalies: associateAnomalies,
        hasAnomalies: associateAnomalies.length > 0,
      });
    });

    // Aggregate Pay-Period KPIs
    const summary = associates.reduce(
      (acc, emp) => {
        acc.totalAssociates += 1;
        acc.totalRegularHours = round2(acc.totalRegularHours + emp.regularHours);
        acc.totalDailyOtHours = round2(acc.totalDailyOtHours + emp.dailyOtHours);
        acc.totalWeeklyOtHours = round2(acc.totalWeeklyOtHours + emp.weeklyOtHours);
        acc.totalOtHours = round2(acc.totalOtHours + emp.totalOtHours);
        acc.totalSundayDiffHours = round2(acc.totalSundayDiffHours + emp.sundayDiffHours);
        acc.autoMealDeductsApplied += emp.autoMealDeductCount;
        acc.openAnomaliesCount += emp.anomalies.length;
        if (emp.hasAnomalies) acc.associatesWithAnomalies += 1;
        acc.totalEstimatedPay = round2(acc.totalEstimatedPay + emp.estimatedGrossPay);
        return acc;
      },
      {
        totalAssociates: 0,
        totalRegularHours: 0,
        totalDailyOtHours: 0,
        totalWeeklyOtHours: 0,
        totalOtHours: 0,
        totalSundayDiffHours: 0,
        autoMealDeductsApplied: 0,
        openAnomaliesCount: 0,
        associatesWithAnomalies: 0,
        totalEstimatedPay: 0,
      }
    );

    return { rules: rules, summary: summary, associates: associates };
  }

  /** Export the evaluated pay period as a payroll-ready audit CSV string. */
  function exportAuditCSV(evaluation) {
    const header = [
      "Employee ID",
      "Employee Name",
      "Department",
      "Hourly Rate",
      "Regular Hrs",
      "Daily OT Hrs",
      "Weekly OT Hrs",
      "Total OT Hrs",
      "Sunday Diff Hrs",
      "Auto-Meal Deducts",
      "Est. Gross Pay",
      "Audit Status",
      "Anomaly Flags",
    ];

    function escapeCell(val) {
      const str = String(val == null ? "" : val);
      return str.includes(",") || str.includes('"') || str.includes("\n")
        ? '"' + str.replace(/"/g, '""') + '"'
        : str;
    }

    const lines = [header.join(",")];
    evaluation.associates.forEach((emp) => {
      const flags = emp.anomalies.map((a) => a.label).join("; ");
      const row = [
        emp.employee_id,
        emp.employee_name,
        emp.department,
        emp.hourly_rate.toFixed(2),
        emp.regularHours.toFixed(2),
        emp.dailyOtHours.toFixed(2),
        emp.weeklyOtHours.toFixed(2),
        emp.totalOtHours.toFixed(2),
        emp.sundayDiffHours.toFixed(2),
        emp.autoMealDeductCount,
        emp.estimatedGrossPay.toFixed(2),
        emp.hasAnomalies ? "NEEDS REVIEW" : "CLEAN",
        flags || "None",
      ];
      lines.push(row.map(escapeCell).join(","));
    });
    return lines.join("\n") + "\n";
  }

// =====================================================================
  // Smart CSV Importer: header-alias auto-detection + column mapping
  // =====================================================================

  /**
   * Every field the auditor understands, with the common header names
   * (aliases) WFM / Dataview exports use. Matching ignores case, spaces,
   * underscores, dashes and punctuation ("Person Number" == "person_number").
   */
  const IMPORT_FIELDS = [
    { key: "employee_id", label: "Employee ID", required: false, aliases: ["employee_id", "person_number", "emp_id", "id", "badge", "employee_number", "emp_no"] },
    { key: "employee_name", label: "Employee Name", required: false, aliases: ["employee_name", "name", "full_name", "associate", "person_name", "employee"] },
    { key: "department", label: "Department (optional)", required: false, aliases: ["department", "dept", "home_department", "org", "cost_center"] },
    { key: "shift_date", label: "Work Date", required: true, aliases: ["date", "work_date", "shift_date", "apply_date", "punch_date"] },
    { key: "in_time", label: "In Punch", required: true, aliases: ["in_punch", "punch_in", "in_time", "start_time", "clock_in", "in"] },
    { key: "out_time", label: "Out Punch", required: true, aliases: ["out_punch", "punch_out", "out_time", "end_time", "clock_out", "out"] },
    { key: "meal_out", label: "Meal Out (optional)", required: false, aliases: ["meal_out", "lunch_out", "break_out", "meal_start"] },
    { key: "meal_in", label: "Meal In (optional)", required: false, aliases: ["meal_in", "lunch_in", "break_in", "meal_end"] },
    { key: "hourly_rate", label: "Hourly Rate (optional)", required: false, aliases: ["hourly_rate", "rate", "pay_rate", "base_rate", "hourly_pay"] },
    { key: "ot_approved", label: "OT Approved (optional)", required: false, aliases: ["ot_approved", "overtime_approved", "ot_approval"] },
    { key: "scheduled_hours", label: "Scheduled Hours (optional)", required: false, aliases: ["scheduled_hours", "sched_hours", "scheduled_hrs"] },
    { key: "day_of_week", label: "Day of Week (optional)", required: false, aliases: ["day_of_week", "day", "weekday"] },
    { key: "notes", label: "Notes (optional)", required: false, aliases: ["notes", "comment", "comments"] },
  ];

  /** Lower-case a header and strip everything that is not a letter or digit. */
  function normalizeHeader(h) {
    return String(h == null ? "" : h)
      .replace(/^\uFEFF/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  /** Split one CSV line into cells (handles quoted commas and "" escapes). */
  function splitCsvLine(line) {
    const cells = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        cells.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  }

  /**
   * Read a CSV into { headers, rows } where each row is an array of cell strings.
   * The header row keeps its ORIGINAL text so the Column Mapper can show it.
   */
  function parseCsvTable(csvText) {
    const lines = String(csvText || "")
      .replace(/^\uFEFF/, "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    if (lines.length === 0) return { headers: [], rows: [] };
    const headers = splitCsvLine(lines[0]);
    const rows = lines.slice(1).map((line) => splitCsvLine(line));
    return { headers: headers, rows: rows };
  }

  /**
   * Auto-detect which CSV column belongs to each auditor field.
   * Returns { mapping: { fieldKey: columnIndex | -1 }, detected: n, total: n }.
   * Each column is used at most once; earlier aliases win.
   */
  function detectColumnMapping(headers) {
    const norm = (headers || []).map(normalizeHeader);
    const used = new Set();
    const mapping = {};
    IMPORT_FIELDS.forEach((field) => {
      let found = -1;
      for (let a = 0; a < field.aliases.length && found === -1; a++) {
        const alias = normalizeHeader(field.aliases[a]);
        for (let c = 0; c < norm.length; c++) {
          if (!used.has(c) && norm[c] === alias) {
            found = c;
            break;
          }
        }
      }
      if (found !== -1) used.add(found);
      mapping[field.key] = found;
    });
    const detected = Object.keys(mapping).filter((k) => mapping[k] !== -1).length;
    return { mapping: mapping, detected: detected, total: IMPORT_FIELDS.length };
  }

  /** List the required pieces that are still unmapped (empty array = ready to import). */
  function validateMapping(mapping) {
    const m = mapping || {};
    const missing = [];
    const has = (k) => m[k] !== undefined && m[k] !== null && m[k] !== -1;
    if (!has("employee_id") && !has("employee_name")) missing.push("Employee ID or Employee Name");
    if (!has("shift_date")) missing.push("Work Date");
    if (!has("in_time")) missing.push("In Punch");
    if (!has("out_time")) missing.push("Out Punch");
    return missing;
  }

  /** Turn many date styles into "YYYY-MM-DD" (returns "" if blank/unreadable). */
  function normalizeDate(value) {
    const s = String(value == null ? "" : value).trim();
    if (!s) return "";
    let m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/.exec(s);
    if (m) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
    m = /^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})/.exec(s); // MM/DD/YYYY (US)
    if (m) {
      const year = m[3].length === 2 ? "20" + m[3] : m[3];
      return year + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
    }
    return "";
  }

  const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  /** Day-of-week abbreviation ("Sun".."Sat") for a "YYYY-MM-DD" date. */
  function dayOfWeekFromIso(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!m) return "";
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return DAY_NAMES[d.getUTCDay()];
  }

  /**
   * Turn many time styles into 24-hour "HH:MM":
   * "8:06 AM", "4:30 pm", "08:06", "8:06:45", "16:30:00", or a full
   * date-time like "12/14/2026 8:06 AM". Returns "" if blank/unreadable.
   */
  function normalizeTime(value) {
    let s = String(value == null ? "" : value).trim();
    if (!s) return "";
    // Drop a leading date if the cell holds a full timestamp
    const dt = /^\d{1,4}[-\/]\d{1,2}[-\/]\d{1,4}[ T]+(.+)$/.exec(s);
    if (dt) s = dt[1].trim();
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp])\.?[Mm]?\.?$/.exec(s) || /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (!m) return "";
    let hours = parseInt(m[1], 10);
    const mins = parseInt(m[2], 10);
    const ampm = m[4] ? m[4].toLowerCase() : null;
    if (mins > 59) return "";
    if (ampm) {
      if (hours < 1 || hours > 12) return "";
      if (ampm === "p" && hours !== 12) hours += 12;
      if (ampm === "a" && hours === 12) hours = 0;
    } else if (hours > 23) {
      return "";
    }
    return String(hours).padStart(2, "0") + ":" + String(mins).padStart(2, "0");
  }

  function parseYesNo(value) {
    const s = String(value == null ? "" : value).trim().toLowerCase();
    return s === "true" || s === "yes" || s === "y" || s === "1" || s === "approved";
  }

  /**
   * Convert a parsed CSV table + column mapping into normalized shift rows
   * that evaluatePayPeriod() understands.
   *
   * Returns { rows, warnings, skipped }.
   * - Missing optional columns get safe defaults (see comments below).
   * - Rows whose Work Date cannot be read are skipped and reported.
   */
  function applyColumnMapping(table, mapping) {
    const m = mapping || {};
    const mapped = (k) => m[k] !== undefined && m[k] !== null && m[k] !== -1;
    const cell = (row, k) => (mapped(k) ? String(row[m[k]] == null ? "" : row[m[k]]).trim() : "");
    const rows = [];
    const warnings = [];
    let skipped = 0;
    let unreadableTimes = 0;

    (table.rows || []).forEach((row, idx) => {
      const lineNo = idx + 2; // +1 for header, +1 because humans count from 1
      const iso = normalizeDate(cell(row, "shift_date"));
      if (!iso) {
        skipped++;
        if (warnings.length < 8) warnings.push("Row " + lineNo + ": Work Date \"" + cell(row, "shift_date") + "\" could not be read, so the row was skipped.");
        return;
      }

      const rawIn = cell(row, "in_time");
      const rawOut = cell(row, "out_time");
      const inTime = normalizeTime(rawIn);
      const outTime = normalizeTime(rawOut);
      if ((rawIn && !inTime) || (rawOut && !outTime)) unreadableTimes++;

      const id = cell(row, "employee_id");
      const name = cell(row, "employee_name");
      const schedText = cell(row, "scheduled_hours");

      rows.push({
        employee_id: id || name || "EMP-UNKNOWN",
        employee_name: name || id || "Unknown Associate",
        department: mapped("department") ? cell(row, "department") || "General" : "General",
        // No rate column -> $0.00/hr, so Estimated Gross shows $0.00 (hours are unaffected).
        hourly_rate: mapped("hourly_rate") ? parseFloat(cell(row, "hourly_rate").replace(/[$,]/g, "")) || 0 : 0,
        // No OT-approval column -> treat OT as approved, so imports are not flooded with "Unapproved OT".
        ot_approved: mapped("ot_approved") ? parseYesNo(cell(row, "ot_approved")) : true,
        shift_date: iso,
        day_of_week: (mapped("day_of_week") && cell(row, "day_of_week")) || dayOfWeekFromIso(iso),
        // No scheduled-hours column -> assume scheduled (NaN), so "Unscheduled Short Punch" is not falsely flagged.
        scheduled_hours: mapped("scheduled_hours") && schedText !== "" ? parseFloat(schedText) || 0 : mapped("scheduled_hours") ? 0 : NaN,
        in_time: inTime,
        out_time: outTime,
        meal_out: normalizeTime(cell(row, "meal_out")),
        meal_in: normalizeTime(cell(row, "meal_in")),
        notes: cell(row, "notes"),
      });
    });

    if (unreadableTimes > 0) {
      warnings.push(unreadableTimes + " punch time(s) could not be read and are treated as missed punches.");
    }
    if (!mapped("hourly_rate")) warnings.push("No Hourly Rate column mapped: Estimated Gross will show $0.00 (hours are still correct).");
    return { rows: rows, warnings: warnings, skipped: skipped };
  }

  /** One-call helper: CSV text -> detected mapping + normalized rows (used by tests). */
  function importCsv(csvText, overrideMapping) {
    const table = parseCsvTable(csvText);
    const detection = detectColumnMapping(table.headers);
    const mapping = Object.assign({}, detection.mapping, overrideMapping || {});
    const missing = validateMapping(mapping);
    if (missing.length > 0) return { table: table, mapping: mapping, missing: missing, rows: [], warnings: [], skipped: 0 };
    const applied = applyColumnMapping(table, mapping);
    return { table: table, mapping: mapping, missing: [], rows: applied.rows, warnings: applied.warnings, skipped: applied.skipped };
  }

  /**
   * A clean synthetic WFM-style template using common export header names
   * (Person Number, Full Name, Work Date, In Punch, ...) so users can see
   * exactly which columns the importer expects. 100% fictional data.
   */
  const SAMPLE_TEMPLATE_CSV = [
    "Person Number,Full Name,Home Department,Work Date,In Punch,Out Punch,Meal Out,Meal In,Hourly Rate,OT Approved,Scheduled Hours",
    "EMP-2001,Alex Rivera,Order Fulfillment,12/14/2026,8:00 AM,4:30 PM,12:00 PM,12:30 PM,21.00,Yes,8.0",
    "EMP-2001,Alex Rivera,Order Fulfillment,12/15/2026,8:06 AM,4:34 PM,12:00 PM,12:30 PM,21.00,Yes,8.0",
    "EMP-2001,Alex Rivera,Order Fulfillment,12/16/2026,8:08 AM,4:38 PM,12:00 PM,12:30 PM,21.00,Yes,8.0",
    "EMP-2001,Alex Rivera,Order Fulfillment,12/17/2026,8:00 AM,3:00 PM,,,21.00,Yes,7.0",
    "EMP-2002,Sam Okafor,Receiving,12/14/2026,7:00 AM,5:00 PM,11:30 AM,12:00 PM,23.50,Yes,9.5",
    "EMP-2002,Sam Okafor,Receiving,12/15/2026,7:00 AM,5:00 PM,11:30 AM,12:00 PM,23.50,Yes,9.5",
    "EMP-2002,Sam Okafor,Receiving,12/18/2026,8:02 AM,,,,,23.50,No,8.0",
    "EMP-2002,Sam Okafor,Receiving,12/20/2026,6:00 AM,7:30 PM,12:00 PM,12:30 PM,23.50,No,8.0",
    "EMP-2003,Jamie Lin,Cold Storage,12/16/2026,8:00 AM,4:30 PM,12:00 PM,12:30 PM,22.00,Yes,8.0",
    "EMP-2003,Jamie Lin,Cold Storage,12/19/2026,10:00 AM,10:22 AM,,,22.00,Yes,0.0",
  ].join("\n") + "\n";

  return {
    DEFAULT_RULES: DEFAULT_RULES,
    round2: round2,
    parseTimeToMinutes: parseTimeToMinutes,
    formatMinutesToTime: formatMinutesToTime,
    roundPunchMinutes: roundPunchMinutes,
    parseCSV: parseCSV,
    evaluateShift: evaluateShift,
    evaluatePayPeriod: evaluatePayPeriod,
    exportAuditCSV: exportAuditCSV,
    IMPORT_FIELDS: IMPORT_FIELDS,
    normalizeHeader: normalizeHeader,
    parseCsvTable: parseCsvTable,
    detectColumnMapping: detectColumnMapping,
    validateMapping: validateMapping,
    normalizeDate: normalizeDate,
    normalizeTime: normalizeTime,
    dayOfWeekFromIso: dayOfWeekFromIso,
    applyColumnMapping: applyColumnMapping,
    importCsv: importCsv,
    SAMPLE_TEMPLATE_CSV: SAMPLE_TEMPLATE_CSV,
  };
});
