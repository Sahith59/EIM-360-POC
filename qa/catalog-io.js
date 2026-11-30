// Excel / CSV import and export for the test case catalog.
// Import understands both layouts testers use:
//   - the client workbook layout: one row per step, the case id/title only on the first row of a case
//   - a flat layout: one row per case, steps in one cell ("1. ...\n2. ...")
// Columns are matched by header name (Test Case ID, Title, Priority, Steps, Expected Result, Preconditions, Area, Suite, Role).
"use strict";
const ExcelJS = require("exceljs");

const SYN = {
  id: ["test case id", "case id", "tc id", "test id", "id", "test case #", "tc #", "tc no", "external id"],
  title: ["title", "test case title", "test case name", "test case", "name", "scenario", "test scenario", "summary"],
  priority: ["priority", "prio", "severity"],
  steps: ["steps", "test steps", "step", "action", "actions", "procedure", "step description"],
  expected: ["expected result", "expected results", "expected", "expected outcome", "expected behaviour", "expected behavior"],
  preconditions: ["preconditions", "pre-conditions", "precondition", "prerequisites", "pre-requisites"],
  area: ["area", "module", "feature", "component"],
  suite: ["suite", "test suite"],
  role: ["role", "user role"],
};
const norm = s => String(s ?? "").toLowerCase().replace(/[_\s]+/g, " ").replace(/[^a-z0-9# -]/g, "").trim();

function mapHeader(cells) {
  const map = {};
  cells.forEach((c, i) => {
    const h = norm(c);
    if (!h) return;
    for (const [k, list] of Object.entries(SYN)) if (map[k] === undefined && list.includes(h)) { map[k] = i; break; }
  });
  return map.title !== undefined && (map.steps !== undefined || map.expected !== undefined) ? map : null;
}

const PRIO = v => { const s = norm(v); if (!s) return ""; if (/^(p?1|p?0|critical|high|blocker|urgent)$/.test(s)) return "High"; if (/^(p?2|medium|normal|major)$/.test(s)) return "Medium"; if (/^(p?[34]|low|minor|trivial)$/.test(s)) return "Low"; return ""; };
function suiteFromSheet(name) {
  const n = norm(name);
  if (/smoke/.test(n)) return "Smoke"; if (/must/.test(n)) return "Must Do"; if (/combin/.test(n)) return "Combinations"; if (/regress|^sheet ?1$/.test(n)) return "Regression";
  return String(name).trim().replace(/\s+/g, " ").toLowerCase().replace(/\b\w/g, c => c.toUpperCase()).slice(0, 40);
}
const splitSteps = v => String(v ?? "").replace(/\r\n?/g, "\n").split(/\n+|(?<=\.)\s+(?=\d+[.)]\s)/).map(s => s.replace(/^\s*(?:step\s*)?\d+\s*[.):-]\s*/i, "").trim()).filter(Boolean);

// rows: array of arrays of cell text. Returns { header, map, cases, warnings }
function parseRows(rows, sheetName) {
  const hi = rows.slice(0, 15).findIndex(r => mapHeader(r));
  if (hi < 0) return { sheet: sheetName, suite: suiteFromSheet(sheetName), cases: [], warnings: ["No header row with Title and Steps (or Expected Result) columns was found."], columns: {} };
  const map = mapHeader(rows[hi]), cases = [], warnings = [];
  const cell = (r, k) => map[k] === undefined ? "" : String(r[map[k]] ?? "").trim();
  let cur = null;
  rows.slice(hi + 1).forEach((r, k) => {
    const id = cell(r, "id"), title = cell(r, "title"), steps = cell(r, "steps"), exp = cell(r, "expected");
    if (!id && !title && !steps && !exp) return;
    if (mapHeader(r)) { if (cur) cases.push(cur); cur = null; return; } // a repeated header row starts a new block
    // merged cells repeat the case id and title on every step row: treat those rows as continuation rows
    const same = cur && (id || title) && id.replace(/\s+/g, "") === cur.clientRef && title === cur.title;
    if ((id || title) && !same) {
      if (cur) cases.push(cur);
      cur = { row: hi + k + 2, rawId: id, clientRef: id.replace(/\s+/g, ""), title, priority: PRIO(cell(r, "priority")), steps: splitSteps(steps), expected: exp, preconditions: cell(r, "preconditions"), area: cell(r, "area"), suite: cell(r, "suite") || suiteFromSheet(sheetName), role: cell(r, "role") };
    } else if (cur) {
      cur.steps.push(...splitSteps(steps));
      if (exp && !cur.expected.includes(exp)) cur.expected = cur.expected ? `${cur.expected} ${exp}` : exp;
    }
  });
  if (cur) cases.push(cur);
  // rows with a title but no steps and no expected result are notes in the sheet (e.g. "Recommended regression pack"), not cases
  const notes = cases.filter(c => !c.steps.length && !c.expected), real = cases.filter(c => c.steps.length || c.expected);
  if (notes.length) warnings.push(`${notes.length} note row${notes.length === 1 ? "" : "s"} without steps or an expected result skipped (e.g. "${notes[0].title || notes[0].rawId}").`);
  real.filter(c => !c.title).forEach(c => warnings.push(`Row ${c.row}: case ${c.clientRef} has no title.`));
  // tidy pasted text: SharePoint link chips like "[SWAT Knowl...Base.docx | Word]" and stray trailing commas
  const tidy = t => String(t || "").replace(/\s*\[[^\]]*\|\s*(Word|Excel|PowerPoint|PDF)\]/g, "").replace(/[\s,;]+$/, "").replace(/\s{2,}/g, " ").trim();
  real.forEach(c => { c.expected = tidy(c.expected); c.title = tidy(c.title); c.steps = c.steps.map(tidy).filter(Boolean); });
  cases.length = 0; cases.push(...real);
  const named = Object.fromEntries(Object.entries(map).map(([k, i]) => [k, String(rows[hi][i] ?? "").trim()]));
  return { sheet: sheetName, suite: suiteFromSheet(sheetName), columns: named, cases, warnings };
}

function parseCsv(text) {
  const rows = []; let row = [], f = "", q = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(f); f = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

const cellText = v => {
  if (v == null) return "";
  if (typeof v === "object") {
    if (v.richText) return v.richText.map(t => t.text).join("");
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return String(v.result);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
  }
  return String(v);
};

// buffer + file name -> { sheets: [...] }
async function parseFile(buf, name) {
  if (/\.csv$/i.test(name)) return { sheets: [parseRows(parseCsv(buf.toString("utf8")), name.replace(/\.csv$/i, ""))] };
  if (!/\.xlsx$/i.test(name)) throw Object.assign(new Error("Upload an Excel workbook (.xlsx) or a CSV file."), { status: 422 });
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch { throw Object.assign(new Error("This file could not be read as an Excel workbook."), { status: 422 }); }
  const sheets = [];
  wb.eachSheet(ws => {
    const rows = [];
    ws.eachRow({ includeEmpty: true }, (r, n) => { const vals = []; r.eachCell({ includeEmpty: true }, (c, col) => { vals[col - 1] = cellText(c.value); }); rows[n - 1] = vals; });
    for (let i = 0; i < rows.length; i++) rows[i] = rows[i] || [];
    sheets.push(parseRows(rows, ws.name));
  });
  return { sheets };
}

// ---------------------------------------------------------------- export
const COLS = [["Case ID", "caseId", 11], ["Client ref", "clientRef", 11], ["Title", "title", 44], ["Suite", "suite", 14], ["Area", "area", 18], ["Priority", "priority", 10], ["Role", "role", 9],
  ["Preconditions", "preconditions", 28], ["Steps", "steps", 60], ["Expected result", "expected", 50], ["Origin", "origin", 16], ["Status", "status", 10], ["Version", "version", 9],
  ["External ID", "externalId", 12], ["External link", "externalUrl", 30], ["Requirement", "requirementRef", 22], ["Updated by", "updatedBy", 18], ["Updated (UTC)", "updatedAt", 20]];
const val = (c, k) => k === "steps" ? c.steps.map((s, i) => `${i + 1}. ${s}`).join("\n") : k === "updatedAt" ? String(c[k] || "").replace("T", " ").slice(0, 19) : c[k] ?? "";

function csvOut(cases) {
  const q = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  return "﻿" + [COLS.map(c => c[0]), ...cases.map(c => COLS.map(([, k]) => val(c, k)))].map(r => r.map(q).join(",")).join("\r\n");
}

function header(ws, cols) {
  ws.columns = cols.map(([h, , w]) => ({ header: h, width: w }));
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" }, name: "Arial", size: 10 };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1D5FA8" } };
  row.alignment = { vertical: "middle" }; row.height = 20;
  ws.views = [{ state: "frozen", ySplit: 1 }];
}

async function xlsxOut(cases, { layout = "flat", title = "EIM 360 test case catalog" } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "EIM 360 · Quality Engineering"; wb.created = new Date();
  if (layout === "client") {
    // one sheet per suite, one row per step: the same layout as the client's TS_REGRESSION workbook
    const suites = [...new Set(cases.map(c => c.suite))];
    for (const s of suites) {
      const ws = wb.addWorksheet(s.slice(0, 31));
      header(ws, [["Test Case ID", 0, 13], ["Title", 0, 46], ["Priority", 0, 10], ["Steps", 0, 60], ["Expected Result", 0, 56]]);
      for (const c of cases.filter(x => x.suite === s)) c.steps.forEach((st, i) => {
        const r = ws.addRow(i === 0 ? [c.clientRef || c.caseId, c.title, c.priority, `${i + 1}. ${st}`, c.expected] : ["", "", "", `${i + 1}. ${st}`, ""]);
        r.alignment = { wrapText: true, vertical: "top" }; r.font = { name: "Arial", size: 10 };
      });
    }
  } else {
    const ws = wb.addWorksheet("Test cases");
    header(ws, COLS);
    for (const c of cases) { const r = ws.addRow(COLS.map(([, k]) => val(c, k))); r.alignment = { wrapText: true, vertical: "top" }; r.font = { name: "Arial", size: 10 }; }
    ws.autoFilter = { from: "A1", to: { row: 1, column: COLS.length } };
    const info = wb.addWorksheet("About");
    info.columns = [{ width: 22 }, { width: 80 }];
    [["Export", title], ["Exported (UTC)", new Date().toISOString().replace("T", " ").slice(0, 19)], ["Cases", cases.length],
      ["Source", "EIM 360 test case catalog (table test_cases)"], ["Re-import", "Edit this sheet and import it again from Test Case Catalog > Import > Excel or CSV. Cases are matched by Case ID / Client ref and suite."]]
      .forEach(r => { const x = info.addRow(r); x.font = { name: "Arial", size: 10 }; x.getCell(1).font = { name: "Arial", size: 10, bold: true }; x.alignment = { wrapText: true, vertical: "top" }; });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function templateOut() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Test cases");
  const cols = [["Test Case ID", 0, 13], ["Title", 0, 44], ["Suite", 0, 14], ["Area", 0, 18], ["Priority", 0, 10], ["Role", 0, 9], ["Preconditions", 0, 30], ["Steps", 0, 60], ["Expected Result", 0, 50]];
  header(ws, cols);
  const ex = ws.addRow(["TC_101", "Verify closure note is required before closing an incident", "Regression", "Incident workflow", "High", "SWAT", "An open incident assigned to the SWAT engineer.",
    "1. Open the incident in edit mode.\n2. Approve the AI review sections.\n3. Click Approve and Resolve without a closure note.", "The incident is not closed and a validation message asks for the closure note."]);
  ex.alignment = { wrapText: true, vertical: "top" }; ex.font = { name: "Arial", size: 10, italic: true, color: { argb: "FF4A5768" } };
  const help = wb.addWorksheet("How to fill");
  help.columns = [{ width: 20 }, { width: 90 }];
  [["Row 2", "Example only: replace or delete it."], ["Title, Steps, Expected Result", "Required."], ["Steps", "One step per line (\"1. ...\" numbering optional), or one row per step with the case id only on the first row (client workbook layout)."],
    ["Priority", "High, Medium or Low (P1/P2/P3 also accepted)."], ["Suite", "Smoke, Regression, Must Do, Combinations, or a new suite name. Empty: the sheet name is used."], ["Role", "SWAT, SME, Manager or Admin."]]
    .forEach(r => { const x = help.addRow(r); x.font = { name: "Arial", size: 10 }; x.getCell(1).font = { name: "Arial", size: 10, bold: true }; x.alignment = { wrapText: true, vertical: "top" }; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { parseFile, parseRows, parseCsv, splitSteps, csvOut, xlsxOut, templateOut, suiteFromSheet };
