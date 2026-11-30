// Start an AI-driven run from the app (Test Case Catalog > Run with AI) and report its progress.
// It runs the same command a tester would type (playwright test -c tests/agent.config.js) with the chosen case ids,
// so a run started from the screen and a run started from the terminal produce the same results and traces.
// One run at a time. Progress is read from the Playwright list reporter output.
"use strict";
const { spawn } = require("child_process");
const path = require("path");
const ROOT = path.join(__dirname, "..");

let job = null;

function start({ caseIds, incident, headed, by }) {
  if (job && job.state === "running") throw Object.assign(new Error(`A run is already in progress (${job.runId}). Wait for it to finish.`), { status: 409 });
  const ids = [...new Set(caseIds)].filter(x => /^[A-Z]{2,4}(-[A-Z]{2,5})?-\d{1,4}$/.test(x)).slice(0, 200);
  if (!ids.length) throw Object.assign(new Error("Choose at least one test case."), { status: 422 });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  const runId = `run-ui-${stamp}`;
  const env = { ...process.env, AGENT_CASES: ids.join(","), QA_RUN_ID: runId, AGENT_WORKERS: headed ? "1" : String(Math.min(4, ids.length)) };
  delete env.PORT; // the test fixtures start their own app instances on free ports
  if (incident && /^INCTSK\d{7}$/.test(incident)) env.AGENT_INCIDENT = incident;
  const args = ["playwright", "test", "-c", "tests/agent.config.js", ...(headed ? ["--headed"] : [])];
  const child = spawn(process.platform === "win32" ? "npx.cmd" : "npx", args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  job = { runId, caseIds: ids, total: ids.length, done: [], state: "running", startedAt: new Date().toISOString(), by, headed: !!headed, incident: env.AGENT_INCIDENT || null, log: [], pid: child.pid };
  const onData = buf => {
    for (const line of String(buf).split(/\r?\n/)) {
      const t = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
      if (!t) continue;
      job.log.push(t); if (job.log.length > 200) job.log.shift();
      // list reporter: "  ✓  3 tests/agent/cases.agent.spec.js:18:26 › AI agent › MST-13 Verify ... (17.2s)"
      const m = t.match(/^([✓✘×-]|ok|x)\s+\d+\s+.*?AI agent\s*›?\s*([A-Z]{2,4}(?:-[A-Z]{2,5})?-\d+)\s+(.*?)\s*\(([\d.]+m?s)\)/);
      if (m && !job.done.some(d => d.caseId === m[2])) job.done.push({ caseId: m[2], title: m[3], status: /✓|ok/.test(m[1]) ? "passed" : "failed", took: m[4] });
      const sum = t.match(/AI agent \((\S+) (\S+)\): .*?\$([\d.]+)/);
      if (sum) job.costUsd = Number(sum[3]);
    }
  };
  child.stdout.on("data", onData); child.stderr.on("data", onData);
  child.on("close", code => { job.state = job.done.length ? "finished" : "failed"; job.exitCode = code; job.finishedAt = new Date().toISOString(); });
  child.on("error", e => { job.state = "failed"; job.error = e.message; });
  return status();
}

function status() {
  if (!job) return { state: "idle" };
  const { log, ...rest } = job;
  return { ...rest, tail: log.slice(-6), passed: job.done.filter(d => d.status === "passed").length, failed: job.done.filter(d => d.status === "failed").length };
}

module.exports = { start, status };
