// AI help for test case authors: review a case (and propose a corrected version), or draft cases from a requirement.
// Uses the same LLM as the test agent (qa/llm.js) and the same application guide, so the wording matches the app.
// Every answer is a suggestion: a person accepts it, edits it or ignores it; AI-drafted cases are saved as Draft.
"use strict";
const fs = require("fs");
const path = require("path");
const llm = require("./llm");
const GUIDE = fs.readFileSync(path.join(__dirname, "agent", "app-guide.md"), "utf8");

const RULES = "Never invent incident numbers, people's names or other specific data values that are not in the guide: describe test data by its properties (for example \"an open incident with an AI prediction and no Knowledge Base recipe\"), and say \"choose an engineer in Worked By\" rather than naming one. Values the tester must type (such as a resolution step text) may be given exactly.";
const SYSTEM = "You are a senior QA lead for the EIM 360 incident management application. You write and review manual test cases that a person or an AI test agent can execute step by step. Use the exact screen, field, button and table names from the application guide. Be concrete and brief. " + RULES + " Answer with one JSON object only.";
const caseText = c => [`Title: ${c.title}`, `Suite: ${c.suite || "-"} · Area: ${c.area || "-"} · Priority: ${c.priority || "-"} · Role: ${c.role || "SWAT"}`, `Preconditions: ${c.preconditions || "(none)"}`, `Steps:\n${(c.steps || []).map((s, i) => `${i + 1}. ${s}`).join("\n")}`, `Expected result: ${c.expected || "(none)"}`].join("\n");

async function review(c) {
  const prompt = [`APPLICATION GUIDE (the requirements)\n${GUIDE}`, `CASE_REVIEW\nReview this manual test case.\n${caseText(c)}`,
    `Check: (1) the title says what is verified; (2) preconditions name the test data needed (e.g. an incident with / without an AI prediction or KB recipe); (3) each step is one action, in order, using the app's real labels; (4) the expected result is observable and specific (UI message, status, and the database table/column where it applies); (5) it matches the application guide (flag anything the app does not do); (6) an AI agent could run it without guessing.`,
    `Return JSON: {"score": 0-100, "verdict": "Ready" | "Needs changes", "summary": "one sentence", "checks": [{"name": "Title"|"Preconditions"|"Steps"|"Expected result"|"Matches the app"|"Runnable by the AI agent", "ok": true|false, "note": "short"}], "issues": [{"severity": "High"|"Medium"|"Low", "field": "title"|"preconditions"|"steps"|"expected", "problem": "...", "fix": "..."}], "suggested": {"title": "...", "preconditions": "...", "steps": ["..."], "expected": "..."}, "changes": ["what you changed and why, one line each"]}. If the case is already good, keep "suggested" identical to the original and say so.`].join("\n\n");
  const r = await llm.complete({ system: SYSTEM, prompt, json: true, maxTokens: 2500 });
  const j = r.json || {};
  return { ...j, model: r.model, provider: r.provider, usage: r.usage, costUsd: r.costUsd, latencyMs: r.latencyMs };
}

async function generate({ requirement, suite, existing = [], max = 6 }) {
  const prompt = [`APPLICATION GUIDE (the requirements of the app under test)\n${GUIDE}`, `CASE_GENERATE\nREQUIREMENT\n${String(requirement).slice(0, 6000)}`,
    existing.length ? `Existing cases in suite "${suite}" (do not duplicate them):\n${existing.slice(0, 80).map(t => "- " + t).join("\n")}` : "",
    `Write up to ${max} manual test cases that together verify every acceptance criterion: the main flow, validation / negative cases and the database effect. Each case must be runnable on the EIM 360 app as described in the guide, one action per step, with an observable expected result (UI and, where relevant, the table and column).`,
    `Return JSON: {"cases": [{"title": "Verify ...", "priority": "High"|"Medium"|"Low", "area": "...", "role": "SWAT", "preconditions": "...", "steps": ["..."], "expected": "...", "covers": ["the acceptance criterion it verifies, short"]}], "coverage": [{"criterion": "...", "covered": true|false}], "notes": "assumptions or questions for the product owner, one sentence"}`].filter(Boolean).join("\n\n");
  const r = await llm.complete({ system: SYSTEM, prompt, json: true, maxTokens: 4000 });
  const j = r.json || {};
  return { cases: (j.cases || []).slice(0, max), coverage: j.coverage || [], notes: j.notes || "", model: r.model, provider: r.provider, usage: r.usage, costUsd: r.costUsd, latencyMs: r.latencyMs };
}

module.exports = { review, generate };
