// AI-driven run: Gemini (or the LLM set in .env) reads each manual test case and drives Chrome through Playwright,
// deciding test data, every action, the resolution steps and the checks. There is no scripted test code per case.
// Which cases: AGENT_CASES = "must" (default: the 30 Incident Management "Must Do" cases), "all", a suite name,
// or a comma-separated list of case ids (e.g. MST-13,MST-24).
const { test } = require("../fixtures");
const agent = require("../../qa/agent/agent");

// cases come from the catalog store (table test_cases), so cases added, edited or imported in the app run as they are now
const store = require("../../qa/catalog-store");
const sel = (process.env.AGENT_CASES || "must").trim();
const ids = /,|^[A-Z]+(-[A-Z]+)?-\d+$/.test(sel) ? sel.split(",").map(s => s.trim()) : null;
const cases = ids ? store.runnable(ids).sort((a, b) => ids.indexOf(a.caseId) - ids.indexOf(b.caseId))
  : sel === "all" ? store.runnable()
  : sel.toLowerCase() === "must" ? store.runnable().filter(c => c.caseId.startsWith("MST-"))
  : store.runnable().filter(c => (c.suite || "").toLowerCase() === sel.toLowerCase());

test.describe("AI agent", () => {
  for (const c of cases) test(`${c.caseId} ${c.title}`, async ({ page, app, step }, testInfo) => {
    const r = await agent.run({ page, app, step, testInfo, caseDef: c });
    if (r.verdict === "fail") {
      const e = new Error(`AI verdict: FAIL (${r.classification || "unclassified"}). ${r.summary}\nExpected: ${r.expected}\nActual: ${r.actual}`);
      e.stack = e.message; throw e;
    }
    if (r.harnessError) { const e = new Error(r.summary); e.stack = e.message; throw e; }
  });
});
