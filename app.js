/**
 * WFM Pay-Rule & Timecard Anomaly Auditor — Browser UI Controller
 * Connects PayRuleEngine to DOM controls, the smart CSV importer + Column Mapper,
 * expandable shift breakdowns, anomaly filtering, and Payroll Audit CSV export.
 *
 * Privacy: uploaded CSVs are read with the browser's FileReader and processed
 * entirely in memory. Nothing is sent to a server.
 */
(function () {
  "use strict";

  const engine = window.PayRuleEngine;
  let currentRows = [];
  let currentFilter = "all";
  let dataSource = "demo"; // "demo" | "import"
  const expandedIds = new Set();

  // Pending upload waiting for the user to confirm the Column Mapper
  let pendingTable = null;
  let pendingMapping = {};
  let pendingFileName = "";

  // DOM references
  const roundingSelect = document.getElementById("roundingSelect");
  const overtimeSelect = document.getElementById("overtimeSelect");
  const autoMealToggle = document.getElementById("autoMealToggle");
  const sundayDiffToggle = document.getElementById("sundayDiffToggle");
  const tableBody = document.getElementById("timecardTableBody");
  const csvUploadInput = document.getElementById("csvUploadInput");
  const resetSampleBtn = document.getElementById("resetSampleBtn");
  const exportCsvBtn = document.getElementById("exportCsvBtn");
  const downloadSampleBtn = document.getElementById("downloadSampleBtn");
  const mapperPanel = document.getElementById("mapperPanel");
  const mapperGrid = document.getElementById("mapperGrid");
  const mapperPreview = document.getElementById("mapperPreview");
  const mapperMessage = document.getElementById("mapperMessage");
  const mapperFileInfo = document.getElementById("mapperFileInfo");
  const mapperDetectBadge = document.getElementById("mapperDetectBadge");
  const importConfirmBtn = document.getElementById("importConfirmBtn");
  const mapperCancelBtn = document.getElementById("mapperCancelBtn");
  const mapperResetBtn = document.getElementById("mapperResetBtn");
  const dataSourceLabel = document.getElementById("dataSourceLabel");
  const timecardHeading = document.getElementById("timecardHeading");

  function getActiveRules() {
    return {
      roundingMode: roundingSelect.value,
      overtimeRule: overtimeSelect.value,
      autoMealDeduct: autoMealToggle.checked,
      sundayDiffEnabled: sundayDiffToggle.checked,
    };
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function downloadText(text, filename) {
    const blob = new Blob([text], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function render() {
    const evaluation = engine.evaluatePayPeriod(currentRows, getActiveRules());
    const s = evaluation.summary;

    // Update KPI cards
    document.getElementById("kpiAssociates").textContent = String(s.totalAssociates);
    document.getElementById("kpiRegular").textContent = s.totalRegularHours.toFixed(2) + "h";
    document.getElementById("kpiOt").textContent = s.totalOtHours.toFixed(2) + "h";
    document.getElementById("kpiAutoMeal").textContent = String(s.autoMealDeductsApplied);
    document.getElementById("kpiAnomalies").textContent = String(s.openAnomaliesCount);

    // Filter associates
    const visible = evaluation.associates.filter((emp) => {
      if (currentFilter === "anomalies") return emp.hasAnomalies;
      if (currentFilter === "clean") return !emp.hasAnomalies;
      return true;
    });

    tableBody.innerHTML = "";

    visible.forEach((emp) => {
      const isExpanded = expandedIds.has(emp.employee_id);
      const tr = document.createElement("tr");
      tr.className = "emp-row";
      tr.dataset.empId = emp.employee_id;

      const badgesHtml = emp.hasAnomalies
        ? emp.anomalies
            .map((a) => '<span class="badge badge-' + a.severity + '" title="' + escapeHtml(a.detail) + '">' + escapeHtml(a.label) + "</span>")
            .join("")
        : '<span class="badge badge-clean">Clean</span>';

      tr.innerHTML =
        '<td><span class="emp-name">' + (isExpanded ? "▾ " : "▸ ") + escapeHtml(emp.employee_name) + '</span>' +
        '<span class="emp-id">' + escapeHtml(emp.employee_id) + " &middot; $" + emp.hourly_rate.toFixed(2) + "/hr</span></td>" +
        "<td>" + escapeHtml(emp.department) + "</td>" +
        '<td class="num">' + emp.regularHours.toFixed(2) + "</td>" +
        '<td class="num">' + emp.dailyOtHours.toFixed(2) + "</td>" +
        '<td class="num">' + emp.weeklyOtHours.toFixed(2) + "</td>" +
        '<td class="num">' + emp.sundayDiffHours.toFixed(2) + "</td>" +
        '<td class="num">' + emp.autoMealDeductCount + "</td>" +
        '<td class="num">$' + emp.estimatedGrossPay.toFixed(2) + "</td>" +
        "<td>" + badgesHtml + "</td>";

      tr.addEventListener("click", () => {
        if (expandedIds.has(emp.employee_id)) expandedIds.delete(emp.employee_id);
        else expandedIds.add(emp.employee_id);
        render();
      });
      tableBody.appendChild(tr);

      // Expandable shift-by-shift punch detail
      if (isExpanded) {
        const detailTr = document.createElement("tr");
        detailTr.className = "detail-row";
        const shiftRowsHtml = emp.shifts
          .map((sh) => {
            const mealCell = sh.autoMealApplied
              ? '<span class="badge badge-warning">-30m Auto</span>'
              : sh.autoMealCancelledByPunch
              ? '<span class="badge badge-clean">Punched (' + sh.mealPunchMinutes + "m)</span>"
              : sh.hasMealPunch
              ? sh.mealPunchMinutes + "m meal"
              : "—";
            const flags = sh.anomalies
              .map((a) => '<span class="badge badge-' + a.severity + '">' + escapeHtml(a.label) + "</span>")
              .join("");
            return (
              "<tr>" +
              "<td>" + escapeHtml(sh.shift_date) + " (" + escapeHtml(sh.day_of_week) + ")</td>" +
              "<td>" + escapeHtml(sh.rawIn) + " – " + escapeHtml(sh.rawOut) + "</td>" +
              "<td>" + escapeHtml(sh.roundedIn) + " – " + escapeHtml(sh.roundedOut) + "</td>" +
              "<td>" + mealCell + "</td>" +
              '<td class="num">' + sh.workedHours.toFixed(2) + "h</td>" +
              '<td class="num">' + sh.regularHours.toFixed(2) + "h</td>" +
              '<td class="num">' + sh.totalOtHours.toFixed(2) + "h</td>" +
              '<td class="num">' + sh.sundayDiffHours.toFixed(2) + "h</td>" +
              "<td>" + (flags || escapeHtml(sh.notes) || "—") + "</td>" +
              "</tr>"
            );
          })
          .join("");

        detailTr.innerHTML =
          '<td colspan="9">' +
          '<table class="shift-table">' +
          "<thead><tr>" +
          "<th>Date</th><th>Raw Punch</th><th>Rounded Punch</th><th>Meal</th>" +
          '<th class="num">Worked</th><th class="num">Reg</th><th class="num">OT</th><th class="num">Sun Diff</th><th>Notes / Flags</th>' +
          "</tr></thead><tbody>" + shiftRowsHtml + "</tbody></table></td>";
        tableBody.appendChild(detailTr);
      }
    });
  }

  // -------------------------------------------------------------------
  // Column Mapper
  // -------------------------------------------------------------------

  function setMapperMessage(text, kind) {
    mapperMessage.textContent = text || "";
    mapperMessage.className = "mapper-message" + (kind ? " " + kind : "");
  }

  /** Build one dropdown per auditor field, pre-filled with the auto-detected column. */
  function buildMapperGrid(autoMapping) {
    mapperGrid.innerHTML = "";
    engine.IMPORT_FIELDS.forEach((field) => {
      const wrap = document.createElement("div");
      wrap.className = "mapper-field";
      const label = document.createElement("label");
      label.setAttribute("for", "map_" + field.key);
      const isAuto = autoMapping[field.key] !== -1;
      label.innerHTML =
        escapeHtml(field.label) +
        (field.required ? " *" : "") +
        (isAuto ? ' <span class="auto-tag">· auto-detected</span>' : "");

      const select = document.createElement("select");
      select.id = "map_" + field.key;
      select.dataset.field = field.key;
      const none = document.createElement("option");
      none.value = "-1";
      none.textContent = "— Not in file —";
      select.appendChild(none);
      pendingTable.headers.forEach((h, idx) => {
        const opt = document.createElement("option");
        opt.value = String(idx);
        opt.textContent = h || "(column " + (idx + 1) + ")";
        select.appendChild(opt);
      });
      select.value = String(pendingMapping[field.key]);
      select.addEventListener("change", () => {
        pendingMapping[field.key] = parseInt(select.value, 10);
        updateMapperPreview();
      });

      wrap.appendChild(label);
      wrap.appendChild(select);
      mapperGrid.appendChild(wrap);
    });
  }

  /** Show the first 3 rows as they will look AFTER mapping + date/time cleanup. */
  function updateMapperPreview() {
    const missing = engine.validateMapping(pendingMapping);
    const cols = [
      ["employee_id", "Employee ID"],
      ["employee_name", "Name"],
      ["department", "Department"],
      ["shift_date", "Work Date"],
      ["day_of_week", "Day"],
      ["in_time", "In"],
      ["out_time", "Out"],
      ["meal_out", "Meal Out"],
      ["meal_in", "Meal In"],
    ];
    const previewTable = { headers: pendingTable.headers, rows: pendingTable.rows.slice(0, 3) };
    const applied = engine.applyColumnMapping(previewTable, pendingMapping);

    let html =
      "<thead><tr>" + cols.map((c) => "<th>" + c[1] + "</th>").join("") + "</tr></thead><tbody>";
    if (applied.rows.length === 0) {
      html += '<tr><td colspan="' + cols.length + '">No preview rows available yet.</td></tr>';
    }
    applied.rows.forEach((r) => {
      html +=
        "<tr>" +
        cols
          .map((c) => {
            const v = r[c[0]];
            return "<td>" + escapeHtml(v === "" || v == null ? "—" : v) + "</td>";
          })
          .join("") +
        "</tr>";
    });
    html += "</tbody>";
    mapperPreview.innerHTML = html;

    if (missing.length > 0) {
      setMapperMessage("Please choose a column for: " + missing.join(", ") + ".", "error");
      importConfirmBtn.disabled = true;
    } else {
      setMapperMessage(
        pendingTable.rows.length + " data row(s) found. Looks good? Click Import & Audit Timecards.",
        "ok"
      );
      importConfirmBtn.disabled = false;
    }
  }

  function openMapper(csvText, fileName) {
    const table = engine.parseCsvTable(csvText);
    if (table.headers.length === 0 || table.rows.length === 0) {
      pendingTable = table;
      mapperPanel.hidden = false;
      mapperGrid.innerHTML = "";
      mapperPreview.innerHTML = "";
      mapperFileInfo.textContent = fileName;
      mapperDetectBadge.textContent = "Empty file";
      setMapperMessage("This file has no header row or no data rows. Please export it again as CSV.", "error");
      importConfirmBtn.disabled = true;
      return;
    }
    const detection = engine.detectColumnMapping(table.headers);
    pendingTable = table;
    pendingMapping = Object.assign({}, detection.mapping);
    pendingFileName = fileName;

    mapperFileInfo.textContent = fileName + " · " + table.rows.length + " data row(s) · " + table.headers.length + " column(s)";
    const keyFields = ["employee_id", "employee_name", "shift_date", "in_time", "out_time"];
    const keyDetected = keyFields.filter((k) => detection.mapping[k] !== -1).length;
    mapperDetectBadge.textContent = "Auto-detected " + keyDetected + " of " + keyFields.length + " key columns";

    buildMapperGrid(detection.mapping);
    updateMapperPreview();
    mapperPanel.hidden = false;
    mapperPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeMapper() {
    mapperPanel.hidden = true;
    pendingTable = null;
    csvUploadInput.value = "";
  }

  function confirmImport() {
    if (!pendingTable) return;
    const missing = engine.validateMapping(pendingMapping);
    if (missing.length > 0) {
      setMapperMessage("Please choose a column for: " + missing.join(", ") + ".", "error");
      return;
    }
    const applied = engine.applyColumnMapping(pendingTable, pendingMapping);
    if (applied.rows.length === 0) {
      setMapperMessage("No rows could be imported. Check that the Work Date column is correct.", "error");
      return;
    }
    currentRows = applied.rows;
    dataSource = "import";
    expandedIds.clear();
    const fileName = pendingFileName;
    closeMapper();

    const associates = new Set(currentRows.map((r) => r.employee_id)).size;
    let msg =
      "Imported " + currentRows.length + " shift row(s) for " + associates + " associate(s) from " + fileName + ".";
    if (applied.skipped > 0) msg += " " + applied.skipped + " row(s) skipped.";
    if (applied.warnings.length > 0) msg += " " + applied.warnings.join(" ");
    dataSourceLabel.textContent = msg;
    timecardHeading.textContent = "Associate Timecards (Imported: " + fileName + ")";
    render();
  }

  async function loadSampleCsv() {
    const resp = await fetch("data/sample-timecards.csv");
    const text = await resp.text();
    currentRows = engine.parseCSV(text);
    dataSource = "demo";
    dataSourceLabel.textContent = "Showing demo data: 11 synthetic associates (Midwest Harbor Logistics).";
    timecardHeading.textContent = "Associate Timecards (Pay Week: Dec 14 – Dec 20, 2026)";
    render();
  }

  function resetToDemo() {
    closeMapper();
    expandedIds.clear();
    loadSampleCsv();
  }

  // -------------------------------------------------------------------
  // Event listeners
  // -------------------------------------------------------------------
  [roundingSelect, overtimeSelect, autoMealToggle, sundayDiffToggle].forEach((el) => {
    el.addEventListener("change", render);
  });

  document.querySelectorAll(".pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentFilter = btn.dataset.filter;
      render();
    });
  });

  // Upload -> read locally -> open the Column Mapper (nothing is imported until confirmed)
  csvUploadInput.addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => openMapper(String(e.target.result || ""), file.name);
    reader.onerror = () => {
      dataSourceLabel.textContent = "Could not read that file. Please try again.";
    };
    reader.readAsText(file);
  });

  importConfirmBtn.addEventListener("click", confirmImport);
  mapperCancelBtn.addEventListener("click", closeMapper);
  mapperResetBtn.addEventListener("click", resetToDemo);
  resetSampleBtn.addEventListener("click", resetToDemo);

  downloadSampleBtn.addEventListener("click", () => {
    downloadText(engine.SAMPLE_TEMPLATE_CSV, "sample-wfm-timecards-template.csv");
  });

  exportCsvBtn.addEventListener("click", () => {
    const evaluation = engine.evaluatePayPeriod(currentRows, getActiveRules());
    downloadText(engine.exportAuditCSV(evaluation), "wfm-payroll-audit.csv");
  });

  loadSampleCsv();
})();
