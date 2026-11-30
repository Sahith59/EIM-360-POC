// Test case catalog store: the single source of test cases for the app, the scripted suite and the AI agent.
//
// Table test_cases holds the current version of every case; test_case_versions keeps every earlier version
// (who changed what, when and why). In the POC the tables live in SQLite (data/qa-catalog.sqlite, Node's built-in
// node:sqlite); BIGQUERY_DDL below is the same model for the production BigQuery dataset.
// On first use the store is seeded from tests/catalog.json (the client's TS_REGRESSION workbook + POC cases).
"use strict";
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.join(__dirname, "..");
const BASELINE = path.join(ROOT, "tests", "catalog.json");
const FILE = process.env.QA_CATALOG_DB || path.join(ROOT, "data", "qa-catalog.sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS test_cases (
  case_id TEXT PRIMARY KEY, client_ref TEXT, title TEXT NOT NULL, area TEXT, role TEXT, priority TEXT,
  preconditions TEXT, steps_json TEXT NOT NULL, expected TEXT, suite TEXT, source TEXT,
  origin TEXT, status TEXT, external_id TEXT, external_url TEXT, requirement_ref TEXT,
  version INTEGER, created_by TEXT, created_at TEXT, updated_by TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS test_case_versions (
  id INTEGER PRIMARY KEY, case_id TEXT, version INTEGER, snapshot_json TEXT, changed_by TEXT, changed_at TEXT, change_note TEXT);
CREATE INDEX IF NOT EXISTS ix_tc_suite ON test_cases(suite, status);
CREATE INDEX IF NOT EXISTS ix_tcv_case ON test_case_versions(case_id, version);`;

// the same model as a BigQuery dataset (shown in the app; used when the catalog moves to the Google stack)
const BIGQUERY_DDL = `CREATE TABLE eim360_qa.test_cases (
  case_id STRING NOT NULL, client_ref STRING, title STRING NOT NULL, area STRING, role STRING, priority STRING,
  preconditions STRING, steps ARRAY<STRING>, expected STRING, suite STRING, source STRING,
  origin STRING, status STRING, external_id STRING, external_url STRING, requirement_ref STRING,
  version INT64, created_by STRING, created_at TIMESTAMP, updated_by STRING, updated_at TIMESTAMP)
CLUSTER BY suite, status;

CREATE TABLE eim360_qa.test_case_versions (
  case_id STRING NOT NULL, version INT64, snapshot JSON, changed_by STRING, changed_at TIMESTAMP, change_note STRING)
PARTITION BY DATE(changed_at);`;

const ORIGINS = ["Client workbook", "POC case", "Manual entry", "Excel import", "Azure DevOps", "AI from requirement"];
const STATUSES = ["Active", "Draft", "Retired"];
const PRIORITIES = ["High", "Medium", "Low"];
const ROLES = ["SWAT", "SME", "Manager", "Admin"];
const PREFIX = { Smoke: "SMK", Regression: "REG", "Must Do": "MST", Combinations: "CMB", "POC extra": "QA-POC", "Azure DevOps": "ADO" };
const FIELDS = ["clientRef", "title", "area", "role", "priority", "preconditions", "steps", "expected", "suite", "source", "status", "externalId", "externalUrl", "requirementRef"];

let db = null;
function conn() {
  if (db) return db;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  db = new DatabaseSync(FILE);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 4000;");
  db.exec(SCHEMA);
  if (db.prepare("SELECT count(*) AS n FROM test_cases").get().n === 0) seed();
  return db;
}

const now = () => new Date().toISOString();
const toRow = c => ({
  caseId: c.case_id, clientRef: c.client_ref || "", title: c.title, area: c.area || "", role: c.role || "SWAT", priority: c.priority || "Medium",
  preconditions: c.preconditions || "", steps: JSON.parse(c.steps_json || "[]"), expected: c.expected || "", suite: c.suite || "", source: c.source || "",
  origin: c.origin || "", status: c.status || "Active", externalId: c.external_id || "", externalUrl: c.external_url || "", requirementRef: c.requirement_ref || "",
  version: c.version || 1, createdBy: c.created_by || "", createdAt: c.created_at || "", updatedBy: c.updated_by || "", updatedAt: c.updated_at || "",
});

function insert(c, by, at) {
  conn().prepare(`INSERT INTO test_cases (case_id, client_ref, title, area, role, priority, preconditions, steps_json, expected, suite, source, origin, status,
    external_id, external_url, requirement_ref, version, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(c.caseId, c.clientRef || null, c.title, c.area || null, c.role || "SWAT", c.priority || "Medium", c.preconditions || "", JSON.stringify(c.steps || []), c.expected || "",
      c.suite || null, c.source || null, c.origin || "Manual entry", c.status || "Active", c.externalId || null, c.externalUrl || null, c.requirementRef || null, 1, by, at, by, at);
  conn().prepare("INSERT INTO test_case_versions (case_id, version, snapshot_json, changed_by, changed_at, change_note) VALUES (?,?,?,?,?,?)")
    .run(c.caseId, 1, JSON.stringify(pick(c)), by, at, c.changeNote || `Created (${c.origin || "Manual entry"})`);
}

function seed() {
  const base = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  const at = "2026-11-18T09:00:00.000Z";
  db.exec("BEGIN");
  try {
    for (const c of base) insert({ ...c, origin: c.clientRef ? "Client workbook" : "POC case", status: "Active", changeNote: c.clientRef ? "Imported from the client TS_REGRESSION workbook" : "POC platform case" }, c.clientRef ? "Import: TS_REGRESSION.xlsx" : "POC team", at);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

const pick = c => Object.fromEntries(FIELDS.map(k => [k, k === "steps" ? (c.steps || []) : (c[k] ?? "")]));

// ---------------------------------------------------------------- reads
function all({ includeRetired = false } = {}) {
  const rows = conn().prepare("SELECT * FROM test_cases ORDER BY rowid").all().map(toRow);
  return includeRetired ? rows : rows.filter(r => r.status !== "Retired");
}
// what the test runners use: active cases only (drafts are not run until a person approves them, unless asked by id)
function runnable(ids) {
  const rows = conn().prepare("SELECT * FROM test_cases ORDER BY rowid").all().map(toRow);
  return ids ? rows.filter(r => ids.includes(r.caseId) && r.status !== "Retired") : rows.filter(r => r.status === "Active");
}
function get(id) { const r = conn().prepare("SELECT * FROM test_cases WHERE case_id = ?").get(id); return r ? toRow(r) : null; }
function history(id) {
  return conn().prepare("SELECT version, snapshot_json, changed_by, changed_at, change_note FROM test_case_versions WHERE case_id = ? ORDER BY version DESC").all(id)
    .map(v => ({ version: v.version, snapshot: JSON.parse(v.snapshot_json), by: v.changed_by, at: v.changed_at, note: v.change_note || "" }));
}

// ---------------------------------------------------------------- validation
function validate(c) {
  const errors = {};
  if (!c.title || String(c.title).trim().length < 5) errors.title = "Enter a title (at least 5 characters).";
  const steps = (c.steps || []).map(s => String(s).trim()).filter(Boolean);
  if (!steps.length) errors.steps = "Add at least one step.";
  if (!c.expected || String(c.expected).trim().length < 5) errors.expected = "Describe the expected result.";
  if (c.priority && !PRIORITIES.includes(c.priority)) errors.priority = "Priority must be High, Medium or Low.";
  if (c.status && !STATUSES.includes(c.status)) errors.status = "Unknown status.";
  if (!c.suite || !String(c.suite).trim()) errors.suite = "Choose a suite.";
  return errors;
}
function clean(c) {
  const s = v => String(v ?? "").replace(/\r\n?/g, "\n").trim();
  return {
    clientRef: s(c.clientRef).slice(0, 40), title: s(c.title).slice(0, 200), area: s(c.area).slice(0, 80), role: ROLES.includes(c.role) ? c.role : "SWAT",
    priority: PRIORITIES.includes(c.priority) ? c.priority : "Medium", preconditions: s(c.preconditions).slice(0, 1000),
    steps: (Array.isArray(c.steps) ? c.steps : String(c.steps || "").split("\n")).map(x => s(x).replace(/^\d+[.)]\s*/, "")).filter(Boolean).slice(0, 40).map(x => x.slice(0, 500)),
    expected: s(c.expected).slice(0, 1500), suite: s(c.suite).slice(0, 60), source: s(c.source).slice(0, 160), status: STATUSES.includes(c.status) ? c.status : undefined,
    externalId: s(c.externalId).slice(0, 40), externalUrl: /^https:\/\//.test(s(c.externalUrl)) ? s(c.externalUrl).slice(0, 400) : "", requirementRef: s(c.requirementRef).slice(0, 200),
  };
}

function nextId(suite) {
  const prefix = PREFIX[suite] || (suite || "TC").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "TC";
  const ids = conn().prepare("SELECT case_id FROM test_cases WHERE case_id LIKE ?").all(prefix + "-%").map(r => Number((r.case_id.match(/-(\d+)$/) || [])[1] || 0));
  const n = Math.max(0, ...ids) + 1;
  return `${prefix}-${String(n).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- writes
function create(input, by) {
  const c = clean(input), errors = validate(c);
  if (Object.keys(errors).length) return { errors };
  const caseId = nextId(c.suite), origin = ORIGINS.includes(input.origin) ? input.origin : "Manual entry";
  insert({ ...c, caseId, origin, status: c.status || "Active", changeNote: String(input.changeNote || "").slice(0, 300) || undefined }, by, now());
  return { case: get(caseId) };
}

const differs = (a, b) => FIELDS.filter(k => k !== "status" || b.status !== undefined).filter(k => JSON.stringify(a[k] ?? "") !== JSON.stringify(b[k] ?? ""));

function update(id, input, by, note) {
  const cur = get(id);
  if (!cur) return { notFound: true };
  const merged = { ...pick(cur), ...Object.fromEntries(Object.entries(clean({ ...pick(cur), ...input })).filter(([, v]) => v !== undefined)) };
  const errors = validate(merged);
  if (Object.keys(errors).length) return { errors };
  const changed = differs(pick(cur), merged);
  if (!changed.length) return { case: cur, unchanged: true };
  const v = cur.version + 1, at = now();
  conn().prepare(`UPDATE test_cases SET client_ref=?, title=?, area=?, role=?, priority=?, preconditions=?, steps_json=?, expected=?, suite=?, source=?, status=?,
    external_id=?, external_url=?, requirement_ref=?, version=?, updated_by=?, updated_at=? WHERE case_id=?`)
    .run(merged.clientRef || null, merged.title, merged.area || null, merged.role, merged.priority, merged.preconditions, JSON.stringify(merged.steps), merged.expected, merged.suite,
      merged.source || null, merged.status || cur.status, merged.externalId || null, merged.externalUrl || null, merged.requirementRef || null, v, by, at, id);
  conn().prepare("INSERT INTO test_case_versions (case_id, version, snapshot_json, changed_by, changed_at, change_note) VALUES (?,?,?,?,?,?)")
    .run(id, v, JSON.stringify(merged), by, at, String(note || "").slice(0, 300) || `Edited: ${changed.join(", ")}`);
  return { case: get(id), changed };
}

// import a batch: rows already matched by the caller (match = existing caseId to update, or null to create)
function importRows(rows, by, origin, note) {
  const out = { created: [], updated: [], unchanged: [], failed: [] };
  conn().exec("BEGIN");
  try {
    for (const r of rows) {
      if (r.match) {
        const u = update(r.match, r.case, by, note);
        if (u.errors) out.failed.push({ title: r.case.title, errors: u.errors }); else (u.unchanged ? out.unchanged : out.updated).push(r.match);
      } else {
        const c = create({ ...r.case, origin, changeNote: note }, by);
        if (c.errors) out.failed.push({ title: r.case.title, errors: c.errors }); else out.created.push(c.case.caseId);
      }
    }
    conn().exec("COMMIT");
  } catch (e) { conn().exec("ROLLBACK"); throw e; }
  return out;
}

// match an incoming case to an existing one: same external id, or same client ref within the same suite, or same title within the suite
function findMatch(c, existing = all({ includeRetired: true })) {
  const t = s => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  return existing.find(e => c.externalId && e.externalId === c.externalId)
    || existing.find(e => c.clientRef && e.clientRef && t(e.clientRef) === t(c.clientRef) && t(e.suite) === t(c.suite))
    || existing.find(e => t(e.title) === t(c.title) && t(e.suite) === t(c.suite)) || null;
}

// put the catalog back to the client workbook baseline (demo reset); history of the removed state is dropped
function resetToBaseline() {
  conn().exec("DELETE FROM test_cases; DELETE FROM test_case_versions;");
  seed();
}

function stats() {
  const rows = all({ includeRetired: true });
  const count = (k, list) => Object.fromEntries(list.map(v => [v, rows.filter(r => r[k] === v).length]));
  const suites = [...new Set(rows.map(r => r.suite))];
  return { total: rows.filter(r => r.status !== "Retired").length, bySuite: count("suite", suites), byOrigin: count("origin", ORIGINS), byStatus: count("status", STATUSES) };
}

module.exports = { all, runnable, get, history, create, update, importRows, findMatch, nextId, resetToBaseline, stats, validate, clean, FILE, BIGQUERY_DDL, ORIGINS, STATUSES, PRIORITIES, ROLES, PREFIX };
