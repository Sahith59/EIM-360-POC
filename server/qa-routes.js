// Quality Engineering API: test case catalog (CRUD, versions, import/export, Azure DevOps, AI review and drafting),
// starting AI-driven runs from the app, and the measured basis for the AI vs manual cost dashboard.
"use strict";
const fs = require("fs");
const path = require("path");
const store = require("../qa/catalog-store");
const io = require("../qa/catalog-io");
const ado = require("../qa/ado");
const jobs = require("../qa/agent-jobs");

const ROOT = path.join(__dirname, "..");
const RUNS = path.join(ROOT, "qa", "runs");
const DATA = path.join(ROOT, "data");

const readBody = (req, limit = 12e6) => new Promise((ok, bad) => {
  let d = "", n = 0;
  req.on("data", c => { n += c.length; if (n > limit) { bad(Object.assign(new Error("The upload is too large (limit 8 MB)."), { status: 413 })); req.destroy(); } else d += c; });
  req.on("end", () => { try { ok(d ? JSON.parse(d) : {}); } catch { ok({}); } });
});
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };

// ---------------------------------------------------------------- prices for the cost dashboard (USD per 1M tokens)
const MODELS = [
  { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", input: 1.5, cached: 0.15, output: 9, note: "Model used in the POC: every token count on this page was measured with it. Gemini API standard paid tier, accessed 19 Nov 2026.", measured: true },
  { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", input: 0.3, cached: 0.03, output: 2.5, note: "Previous-generation Flash model. Projected with the same token counts as 3.5 Flash; not run in the POC, so its accuracy on these cases is untested. Google is retiring 2.5 models: check availability for your Vertex AI region.", measured: false },
];

// the run the dashboard is based on: the newest AI-driven run with at least 20 cases (or the one asked for)
function basis(runId) {
  const runs = fs.existsSync(RUNS) ? fs.readdirSync(RUNS).map(id => ({ id, r: readJson(path.join(RUNS, id, "run.json"), null) })).filter(x => x.r && x.r.ai && x.r.ai.agent && x.r.ai.agent.cases > 0) : [];
  runs.sort((a, b) => String(b.r.startedAt).localeCompare(String(a.r.startedAt)));
  const candidates = runs.filter(x => x.r.ai.agent.cases >= 20).map(x => ({ id: x.id, startedAt: x.r.startedAt, cases: x.r.ai.agent.cases, costUsd: x.r.ai.agent.costUsd, build: x.r.build && x.r.build.version }));
  const pick = runs.find(x => x.id === runId) || runs.find(x => x.r.ai.agent.cases >= 20) || runs[0];
  const manual = readJson(path.join(DATA, "manual-timings.json"), []);
  const secs = manual.map(m => m.seconds).sort((a, b) => a - b);
  const out = { models: MODELS, candidates, catalog: store.stats(), manual: { count: manual.length, cases: [...new Set(manual.map(m => m.caseId))].length, avgSec: secs.length ? secs.reduce((a, b) => a + b, 0) / secs.length : null, medianSec: secs.length ? secs[Math.floor(secs.length / 2)] : null, timings: manual.slice(-50) } };
  if (!pick) return { ...out, run: null };
  const r = pick.r, A = r.ai.agent;
  const perCase = r.tests.filter(t => t.agent && t.agent.usage).map(t => ({ caseId: t.caseId, title: t.title, status: t.status, verdict: t.agent.verdict, input: t.agent.usage.input || 0, cached: t.agent.usage.cached || 0, output: t.agent.usage.output || 0, costUsd: t.agent.costUsd || 0, wallMs: t.agent.wallMs || t.durationMs || 0, calls: t.agent.calls || 0, actions: t.agent.actions || 0, queries: (t.agent.queries || []).length, idx: t.idx }));
  out.run = { id: pick.id, startedAt: r.startedAt, build: r.build && r.build.version, durationMs: r.durationMs, workers: r.workers, model: A.model, provider: A.provider, cases: perCase.length, totals: r.totals, calls: A.calls, actions: A.actions, queries: A.queries, input: A.inputTokens, cached: A.cachedTokens, output: A.outputTokens, costUsd: A.costUsd, perCase };
  return out;
}

// newest result of every case across all runs (for the catalog's "Latest result" column); cached until a run changes
let latestCache = { key: "", map: {} };
function latestResults() {
  if (!fs.existsSync(RUNS)) return {};
  const dirs = fs.readdirSync(RUNS).filter(d => fs.existsSync(path.join(RUNS, d, "run.json")));
  const key = dirs.map(d => d + fs.statSync(path.join(RUNS, d, "run.json")).mtimeMs).join("|");
  if (key === latestCache.key) return latestCache.map;
  const map = {};
  dirs.map(d => readJson(path.join(RUNS, d, "run.json"), null)).filter(Boolean).sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
    .forEach(r => r.tests.forEach(t => { map[t.caseId] = { runId: r.id, idx: t.idx, status: t.status, at: r.startedAt, ai: !!t.agent, verdict: t.agent && t.agent.verdict, costUsd: t.agent && t.agent.costUsd, wallMs: t.agent ? t.agent.wallMs : t.durationMs }; }));
  latestCache = { key, map };
  return map;
}

async function handle(req, res, p, { role, user, send, deny }) {
  const m = req.method;
  const canEdit = role !== "Manager";
  const ro = () => deny("Managers have view-only access to the test case catalog.");
  const fail = e => send(res, e.status || 500, { error: e.status ? e.message : "The request failed. See the server log." });
  try {
    // ---- catalog
    if (p === "/api/qa/catalog" && m === "GET") return send(res, 200, store.all({ includeRetired: /all=1/.test(req.url) })), true;
    if (p === "/api/qa/catalog" && m === "POST") {
      if (!canEdit) return ro(), true;
      const r = store.create(await readBody(req), user);
      return send(res, r.errors ? 422 : 200, r.errors ? { error: "Please correct the highlighted fields.", errors: r.errors } : r.case), true;
    }
    if (p === "/api/qa/catalog/meta") return send(res, 200, { stats: store.stats(), ddl: store.BIGQUERY_DDL, file: path.relative(ROOT, store.FILE), origins: store.ORIGINS, priorities: store.PRIORITIES, roles: store.ROLES, ado: ado.publicSettings(), latest: latestResults(), suites: [...new Set(store.all({ includeRetired: true }).map(c => c.suite))], areas: [...new Set(store.all().map(c => c.area).filter(Boolean))].sort() }), true;
    if (p === "/api/qa/catalog/reset" && m === "POST") {
      if (role !== "Admin" && role !== "SWAT") return ro(), true;
      store.resetToBaseline(); return send(res, 200, { ok: true, stats: store.stats() }), true;
    }
    let x = p.match(/^\/api\/qa\/catalog\/export\.(xlsx|csv)$/);
    if (x) {
      const ids = new URL(req.url, "http://x").searchParams.get("ids");
      const layout = new URL(req.url, "http://x").searchParams.get("layout") || "flat";
      let cases = store.all();
      if (ids) { const set = new Set(ids.split(",")); cases = cases.filter(c => set.has(c.caseId)); }
      const stamp = new Date().toISOString().slice(0, 10);
      if (x[1] === "csv") { res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="EIM360_test_cases_${stamp}.csv"`, "Cache-Control": "no-store" }); res.end(io.csvOut(cases)); return true; }
      const buf = await io.xlsxOut(cases, { layout });
      res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="EIM360_test_cases_${layout === "client" ? "client_layout_" : ""}${stamp}.xlsx"`, "Cache-Control": "no-store" });
      res.end(buf); return true;
    }
    if (p === "/api/qa/catalog/template.xlsx") {
      const buf = await io.templateOut();
      res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="EIM360_test_case_template.xlsx"`, "Cache-Control": "no-store" });
      res.end(buf); return true;
    }
    // import: parse an uploaded file and say, case by case, what an import would do
    if (p === "/api/qa/catalog/import/parse" && m === "POST") {
      if (!canEdit) return ro(), true;
      const b = await readBody(req);
      const buf = Buffer.from(String(b.data || ""), "base64");
      if (!buf.length) return send(res, 422, { error: "Choose a file to import." }), true;
      const parsed = await io.parseFile(buf, String(b.name || "upload.xlsx"));
      return send(res, 200, { name: b.name, sheets: parsed.sheets.map(s => ({ ...s, cases: s.cases.map(c => withMatch(c)) })) }), true;
    }
    // preview rows from any source (Excel, Azure DevOps, AI drafts) against the catalog
    if (p === "/api/qa/catalog/import/match" && m === "POST") {
      const b = await readBody(req);
      return send(res, 200, { cases: (b.cases || []).slice(0, 2000).map(c => withMatch(c)) }), true;
    }
    if (p === "/api/qa/catalog/import/commit" && m === "POST") {
      if (!canEdit) return ro(), true;
      const b = await readBody(req);
      const origin = store.ORIGINS.includes(b.origin) ? b.origin : "Excel import";
      const status = b.status === "Draft" ? "Draft" : undefined;
      const rows = (b.cases || []).slice(0, 2000).map(c => {
        const match = c.updateId || null;
        const caseIn = Object.fromEntries(Object.entries({ ...c, status: match ? undefined : (status || c.status) }).filter(([k, v]) => v !== undefined && v !== "" && !["updateId", "match", "row", "diff", "state"].includes(k)));
        return { match, case: caseIn };
      });
      const out = store.importRows(rows, user, origin, String(b.note || "").slice(0, 200) || `${origin}${b.sourceName ? ": " + b.sourceName : ""}`);
      return send(res, 200, out), true;
    }
    x = p.match(/^\/api\/qa\/catalog\/([A-Z]{2,4}(?:-[A-Z]{2,5})?-\d{1,4})$/);
    if (x) {
      if (m === "GET") { const c = store.get(x[1]); return send(res, c ? 200 : 404, c ? { ...c, history: store.history(x[1]) } : { error: "Test case not found" }), true; }
      if (m === "PUT") {
        if (!canEdit) return ro(), true;
        const b = await readBody(req);
        const r = store.update(x[1], b.case || {}, user, b.note);
        if (r.notFound) return send(res, 404, { error: "Test case not found" }), true;
        return send(res, r.errors ? 422 : 200, r.errors ? { error: "Please correct the highlighted fields.", errors: r.errors } : { ...r.case, history: store.history(x[1]), unchanged: !!r.unchanged }), true;
      }
    }
    // ---- AI help for authors
    if (p === "/api/qa/catalog/ai-review" && m === "POST") {
      if (!canEdit) return ro(), true;
      const b = await readBody(req);
      const c = b.case || (b.caseId && store.get(b.caseId));
      if (!c || !c.title) return send(res, 422, { error: "Nothing to review." }), true;
      return send(res, 200, await require("../qa/case-ai").review(c)), true;
    }
    if (p === "/api/qa/catalog/ai-generate" && m === "POST") {
      if (!canEdit) return ro(), true;
      const b = await readBody(req);
      const text = String(b.requirement || "").trim();
      if (text.length < 30) return send(res, 422, { error: "Paste the requirement or user story (at least a couple of sentences), or pick a work item." }), true;
      const suite = String(b.suite || "Regression");
      const existing = store.all().filter(c => c.suite === suite).map(c => c.title);
      const r = await require("../qa/case-ai").generate({ requirement: text, suite, existing, max: Math.min(8, Math.max(2, Number(b.max) || 6)) });
      r.cases = r.cases.map(c => withMatch({ ...c, suite, requirementRef: String(b.requirementRef || "").slice(0, 200), steps: Array.isArray(c.steps) ? c.steps : [] }));
      return send(res, 200, r), true;
    }
    // ---- Azure DevOps
    if (p === "/api/qa/ado/settings") return send(res, 200, ado.publicSettings()), true;
    if (p === "/api/qa/ado/connect" && m === "POST") { if (!canEdit) return ro(), true; const b = await readBody(req); return send(res, 200, await ado.connect(b)), true; }
    if (p === "/api/qa/ado/forget" && m === "POST") { ado.forget(); return send(res, 200, ado.publicSettings()), true; }
    if (p === "/api/qa/ado/suites" && m === "POST") { const b = await readBody(req); return send(res, 200, await ado.suites(b, b.planId)), true; }
    if (p === "/api/qa/ado/pull" && m === "POST") {
      if (!canEdit) return ro(), true;
      const b = await readBody(req);
      const r = await ado.pull(b);
      return send(res, 200, { sample: r.sample, cases: r.cases.map(c => withMatch(c)) }), true;
    }
    if (p === "/api/qa/ado/stories") return send(res, 200, ado.sampleStories()), true;
    if (p === "/api/qa/ado/story" && m === "POST") { const b = await readBody(req); return send(res, 200, await ado.story(b, b.id)), true; }
    // ---- AI runs started from the app
    if (p === "/api/qa/agent-jobs" && m === "POST") {
      if (!canEdit) return ro(), true;
      const b = await readBody(req);
      return send(res, 200, jobs.start({ caseIds: b.caseIds || [], incident: b.incident, headed: !!b.headed, by: user })), true;
    }
    if (p === "/api/qa/agent-jobs/current") return send(res, 200, jobs.status()), true;
    // ---- cost dashboard
    if (p === "/api/qa/value") return send(res, 200, basis(new URL(req.url, "http://x").searchParams.get("run"))), true;
  } catch (e) { if (!e.status) console.error(e); fail(e); return true; }
  return false;
}

// what importing this case would do: create it, update an existing case (and which fields change), or nothing
function withMatch(c) {
  const clean = store.clean(c);
  const e = store.findMatch(clean);
  const errors = store.validate({ ...clean, suite: clean.suite || "x" });
  if (!e) return { ...c, ...clean, state: Object.keys(errors).length ? "invalid" : "new", errors };
  const fields = ["title", "priority", "preconditions", "steps", "expected", "area"].filter(k => clean[k] && JSON.stringify(clean[k]) !== JSON.stringify(e[k]));
  return { ...c, ...clean, state: Object.keys(errors).length ? "invalid" : fields.length ? "update" : "same", updateId: e.caseId, diff: fields, errors, existing: { caseId: e.caseId, version: e.version, status: e.status } };
}

module.exports = { handle, basis, MODELS };
