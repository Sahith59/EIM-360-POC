// Routed run: AI only when a test fails.
//   1. Playwright replays the scripted tests (no AI, no tokens). The scripts check the page and the database.
//   2. Only the cases that failed (or need review) are sent to the AI agent: Gemini re-runs each one itself,
//      decides whether it is a product defect, a changed screen (script out of date) or bad test data,
//      and writes the root cause.
//   3. A summary of both stages (time, tokens, cost) is written to qa/runs/<id>-routing.json.
// Usage:  npm run test:routed                (the 30 Must Do cases)
//         npm run test:routed -- MST-13,MST-24
//         npm run test:routed -- all         (every scripted case)
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const RUNS = path.join(ROOT, "qa", "runs");
const sel = (process.argv[2] || "MST").trim();
const pad = n => String(n).padStart(2, "0");
const d = new Date();
const base = process.env.QA_RUN_ID || `run-routed-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
// Playwright matches --grep against the full title ("Client · Must Do › MST-13 Verify ..."), so no ^ anchor
const grep = sel === "all" ? null : sel.includes(",") || /-\d+$/.test(sel) ? sel.split(",").map(s => `\\b${s.trim()} `).join("|") : `\\b${sel}-\\d+ `;
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const run = (args, env) => spawnSync(npx, args, { stdio: "inherit", cwd: ROOT, env: { ...process.env, ...env } });

// ---- stage 1: scripted replay, no AI
const t1 = Date.now();
const scriptsId = `${base}-scripts`;
run(["playwright", "test", "-c", "tests/playwright.config.js", ...(grep ? ["--grep", grep] : [])], { QA_RUN_ID: scriptsId, LLM_PROVIDER: "off" });
const s = JSON.parse(fs.readFileSync(path.join(RUNS, scriptsId, "run.json"), "utf8"));
const stage1 = { runId: scriptsId, wallMs: Date.now() - t1, durationMs: s.durationMs, workers: s.workers, totals: s.totals, tokens: 0, costUsd: 0 };
const failing = s.tests.filter(t => t.status !== "passed" && t.status !== "skipped").map(t => t.caseId);
const passed = s.tests.filter(t => t.status === "passed").map(t => t.caseId);

// ---- stage 2: AI agent on the failures only
let stage2 = { runId: null, cases: 0, wallMs: 0, costUsd: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, verdicts: {} };
if (failing.length) {
  const t2 = Date.now(), aiId = `${base}-ai`;
  run(["playwright", "test", "-c", "tests/agent.config.js"], { QA_RUN_ID: aiId, AGENT_CASES: failing.join(","), AGENT_WORKERS: String(Math.min(4, failing.length)) });
  const a = JSON.parse(fs.readFileSync(path.join(RUNS, aiId, "run.json"), "utf8"));
  const A = (a.ai && a.ai.agent) || {};
  stage2 = { runId: aiId, cases: failing.length, wallMs: Date.now() - t2, durationMs: a.durationMs, costUsd: A.costUsd || 0, inputTokens: A.inputTokens || 0, cachedTokens: A.cachedTokens || 0, outputTokens: A.outputTokens || 0,
    verdicts: Object.fromEntries(a.tests.map(t => [t.caseId, { status: t.status, verdict: t.agent && t.agent.verdict, costUsd: t.agent && t.agent.costUsd, category: t.analysis && t.analysis.category, rootCause: t.analysis && String(t.analysis.rootCause || "").slice(0, 300) }])) };
}
// final result per case: a script pass stands; a script failure stands unless the AI explains it, and the AI may not
// overturn a failure by itself: script fail + AI pass goes to a person (a changed screen, or a path the AI did not take)
const final = {};
for (const t of s.tests) {
  const v = stage2.verdicts[t.caseId];
  final[t.caseId] = t.status === "passed" ? "passed (script)" : !v ? "review" : v.verdict === "fail" ? "failed (script + AI agree)" : v.verdict === "pass" ? "review (script failed, AI passed)" : "review (AI inconclusive)";
}
const count = k => Object.values(final).filter(x => x.startsWith(k)).length;
const out = { id: base, final, result: { passed: count("passed"), failed: count("failed"), review: count("review") }, selection: sel, build: s.build, startedAt: d.toISOString(), finishedAt: new Date().toISOString(), cases: s.tests.length, passedByScript: passed.length, sentToAi: failing,
  stage1, stage2, total: { wallMs: stage1.wallMs + stage2.wallMs, costUsd: stage2.costUsd, tokens: stage2.inputTokens + stage2.outputTokens } };
fs.writeFileSync(path.join(RUNS, `${base}-routing.json`), JSON.stringify(out, null, 2));
console.log(`\nRouted run ${base}: ${s.tests.length} cases. Scripts passed ${passed.length} with no AI (${(stage1.durationMs / 1000).toFixed(1)} s).`);
console.log(failing.length ? `AI agent re-ran ${failing.length} failing case(s): ${failing.join(", ")} · ${(stage2.wallMs / 1000).toFixed(1)} s · $${stage2.costUsd.toFixed(4)}` : "No failures: no AI tokens used.");
console.log(`Result: ${out.result.passed} passed, ${out.result.failed} failed (script and AI agree), ${out.result.review} to a person (script and AI disagree, or AI unsure).`);
console.log(`Total: ${(out.total.wallMs / 1000).toFixed(1)} s, $${out.total.costUsd.toFixed(4)} of AI. Summary: qa/runs/${base}-routing.json`);
