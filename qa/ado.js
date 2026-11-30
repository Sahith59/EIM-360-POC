// Azure DevOps (Azure Test Plans) connector: pull manual test cases into the catalog, with a deep link back to
// each work item, and read user stories so the AI can draft test cases from requirements.
//
// Auth: a Personal Access Token with "Test Management (Read)" and "Work Items (Read)" scopes. The token is taken
// from .env (ADO_PAT) or typed in the app; a typed token is held in server memory only and never written to disk.
// Endpoints used (api-version 7.1):
//   GET  {org}/_apis/projects/{project}                                   test the connection
//   GET  {org}/{project}/_apis/testplan/plans                             test plans
//   GET  {org}/{project}/_apis/testplan/Plans/{plan}/suites               suites of a plan
//   GET  {org}/{project}/_apis/testplan/Plans/{plan}/Suites/{suite}/TestCase   test cases in a suite
//   POST {org}/{project}/_apis/wit/wiql                                   all Test Case work items (no plan)
//   GET  {org}/{project}/_apis/wit/workitems?ids=...&fields=...           titles, steps XML, priority, area
// Test steps live in the work item field Microsoft.VSTS.TCM.Steps as XML (one <step> per action, each with an
// action and an expected-result string, both HTML).
// "Sample" mode serves a built-in project with the same response shapes, for demos without an Azure DevOps account.
"use strict";

const API = "api-version=7.1";
const FIELDS = ["System.Id", "System.Title", "System.State", "System.AreaPath", "System.Description", "Microsoft.VSTS.Common.Priority", "Microsoft.VSTS.TCM.Steps", "System.WorkItemType", "System.ChangedDate"];
let memory = null; // { org, project, pat } typed in the app (memory only)

function settings() {
  const e = process.env;
  const m = memory || {};
  return { org: m.org || e.ADO_ORG || "", project: m.project || e.ADO_PROJECT || "", pat: m.pat || e.ADO_PAT || "", patSource: m.pat ? "typed (memory only)" : e.ADO_PAT ? ".env" : "" };
}
function remember({ org, project, pat }) {
  const cur = settings();
  memory = { org: String(org || cur.org).trim(), project: String(project || cur.project).trim(), pat: pat ? String(pat).trim() : (memory && memory.pat) || "" };
}
function forget() { memory = null; }
const publicSettings = () => { const s = settings(); return { org: s.org, project: s.project, hasPat: !!s.pat, patSource: s.patSource }; };

const valid = s => /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(s);
const err = (msg, status = 422) => Object.assign(new Error(msg), { status });

async function call(s, url, { method = "GET", body } = {}) {
  if (!valid(s.org) || !valid(s.project)) throw err("Enter the Azure DevOps organization and project names.");
  if (!s.pat) throw err("Enter a Personal Access Token (Test Management: Read, Work Items: Read).");
  const full = `https://dev.azure.com/${encodeURIComponent(s.org)}${url}${url.includes("?") ? "&" : "?"}${API}`;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
  let r;
  try {
    r = await fetch(full, { method, signal: ctl.signal, headers: { Authorization: "Basic " + Buffer.from(":" + s.pat).toString("base64"), Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  } catch (e) { throw err(`Could not reach Azure DevOps (${e.name === "AbortError" ? "timed out" : e.message}).`, 502); } finally { clearTimeout(t); }
  if (r.status === 203 || r.status === 302 || r.status === 401) throw err("Azure DevOps rejected the token. Check that the PAT is valid for this organization and has Test Management and Work Items read access.", 401);
  if (r.status === 404) throw err(`Not found in Azure DevOps: check the organization "${s.org}" and project "${s.project}".`, 404);
  if (!r.ok) throw err(`Azure DevOps answered ${r.status}${r.statusText ? " " + r.statusText : ""}.`, 502);
  const data = await r.json().catch(() => null);
  if (!data) throw err("Azure DevOps returned an unexpected response.", 502);
  return { data, continuation: r.headers.get("x-ms-continuationtoken") };
}
const P = s => `/${encodeURIComponent(s.project)}`;

// ---------------------------------------------------------------- parsing (shared by live and sample)
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = t => String(t || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m);
const htmlText = h => decode(String(h || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

// Microsoft.VSTS.TCM.Steps XML -> [{ action, expected }]
function parseSteps(xml) {
  const out = [];
  const re = /<step\b[^>]*>([\s\S]*?)<\/step>|<compref\b[^>]*\bref="(\d+)"[^>]*\/?>/gi;
  let m;
  while ((m = re.exec(String(xml || "")))) {
    if (m[2]) { out.push({ action: `Run shared steps #${m[2]} (shared step set in Azure DevOps)`, expected: "" }); continue; }
    const parts = [...m[1].matchAll(/<parameterizedString\b[^>]*>([\s\S]*?)<\/parameterizedString>|<parameterizedString\b[^>]*\/>/gi)].map(p => htmlText(decode(p[1] || "")));
    if (parts[0]) out.push({ action: parts[0], expected: parts[1] || "" });
  }
  return out;
}
const PRIO = { 1: "High", 2: "High", 3: "Medium", 4: "Low" };

function toCase(wi, ctx) {
  const f = wi.fields || {};
  const steps = parseSteps(f["Microsoft.VSTS.TCM.Steps"]);
  const exps = steps.map((s, i) => s.expected ? { i, e: s.expected } : null).filter(Boolean);
  const expected = exps.length === 1 ? exps[0].e : exps.map(x => `Step ${x.i + 1}: ${x.e}`).join(" ");
  const area = String(f["System.AreaPath"] || "").split("\\").pop();
  return {
    externalId: `ADO-${wi.id}`, clientRef: `ADO-${wi.id}`,
    externalUrl: ctx.sample ? "" : `https://dev.azure.com/${encodeURIComponent(ctx.org)}/${encodeURIComponent(ctx.project)}/_workitems/edit/${wi.id}`,
    title: String(f["System.Title"] || "").trim(), priority: PRIO[f["Microsoft.VSTS.Common.Priority"]] || "Medium", area: area === ctx.project ? "" : area,
    preconditions: htmlText(f["System.Description"]), steps: steps.map(s => s.action), expected, suite: ctx.suite || "Azure DevOps",
    source: `Azure DevOps${ctx.sample ? " (sample)" : ""} · ${ctx.project}${ctx.planName ? " · " + ctx.planName : ""}${ctx.suiteName ? " / " + ctx.suiteName : ""}`,
    adoState: f["System.State"] || "", adoChanged: f["System.ChangedDate"] || "",
  };
}

// ---------------------------------------------------------------- sample project (same shapes as the REST API)
const X = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const stepsXml = list => `<steps id="0" last="${list.length + 1}">` + list.map(([a, e], i) => `<step id="${i + 2}" type="${e ? "ValidateStep" : "ActionStep"}"><parameterizedString isformatted="true">${X(`<DIV><P>${X(a)}</P></DIV>`)}</parameterizedString><parameterizedString isformatted="true">${e ? X(`<DIV><P>${X(e)}</P></DIV>`) : ""}</parameterizedString><description/></step>`).join("") + "</steps>";
const wi = (id, title, prio, area, desc, steps) => ({ id, fields: { "System.Id": id, "System.WorkItemType": "Test Case", "System.Title": title, "System.State": "Ready", "System.AreaPath": `EIM360\\${area}`, "System.Description": desc ? `<div>${X(desc)}</div>` : "", "Microsoft.VSTS.Common.Priority": prio, "Microsoft.VSTS.TCM.Steps": stepsXml(steps), "System.ChangedDate": "2026-11-27T15:12:00Z" } });
const SAMPLE = {
  org: "eim-sample", project: "EIM360",
  plans: [{ id: 41, name: "EIM 360 · Release 2.5 regression", state: "Active" }],
  suites: { 41: [{ id: 410, name: "EIM 360 · Release 2.5 regression", parentSuite: null }, { id: 412, name: "Incident Edit · validation", parentSuite: { id: 410 } }, { id: 413, name: "Incident Edit · workflow", parentSuite: { id: 410 } }, { id: 414, name: "Data integrity", parentSuite: { id: 410 } }] },
  suiteCases: { 412: [5101, 5102], 413: [5104, 5105, 5106], 414: [5107, 5108], 410: [] },
  items: [
    wi(5101, "Verify corrected failure details shorter than 10 characters are rejected", 2, "Incident Edit", "An open incident that has an AI failure prediction.",
      [["Open the incident in edit mode and choose Worked By.", ""], ["Reject the AI failure details and type \"too short\" (9 characters).", ""], ["Approve the issue category and the resolution steps, then click Approve One Time.", "The page shows \"Please correct the highlighted fields.\" with a message under Failure Details, and nothing is saved: the incident status does not change."]]),
    wi(5102, "Verify Worked By is required before a review can be approved", 1, "Incident Edit", "An open incident with an AI prediction and a Knowledge Base recipe.",
      [["Open the incident in edit mode. Leave Worked By empty.", ""], ["Approve the failure details, the issue category and the resolution steps.", ""], ["Click Approve One Time.", "A message under Worked By says it is required and the incident is not approved (status unchanged, no row in incident_task_event)."]]),
    wi(5104, "Verify Save Work In Progress writes no resolution rows", 2, "Incident Edit", "An open incident with no AI prediction.",
      [["Open the incident in edit mode, choose Worked By and add one resolution step.", ""], ["Click Save Work In Progress.", "Toast \"Work in progress saved\". The incident status is In Progress."], ["Check the resolution_execution table for this incident.", "No resolution_execution rows exist for the incident."]]),
    wi(5105, "Verify Approve & Add to KB creates version 1 for an interface and category with no recipe", 1, "Knowledge Base", "An open incident whose interface + predicted category has no Knowledge Base recipe (\"No KB match\").",
      [["Open the incident in edit mode, choose Worked By and approve the failure details and category.", ""], ["Add two resolution steps.", ""], ["Click Approve & Add to KB.", "Toast \"Approved and added to the Knowledge Base\"; status Can be Closed."], ["Check swat_kb for this interface and category.", "Exactly one active row (active_flag = 1), version 1, with the two steps."]]),
    wi(5106, "Verify the Activity history records an approval", 3, "Incident Edit", "",
      [["Open an open incident with an AI prediction and a KB recipe in edit mode.", ""], ["Choose Worked By, approve all three AI predictions and click Approve One Time.", ""], ["Scroll to the Activity section.", "A new Activity entry records the approval with the engineer's name."]]),
    wi(5107, "Verify < > [ ] characters in a resolution step are stored exactly", 2, "Data integrity", "An open incident with no KB match.",
      [["Open the incident in edit mode, choose Worked By, approve the failure details and category.", ""], ["Add the step: Check <job_name> output in [landing] folder", ""], ["Click Approve One Time.", "The step is saved and shown exactly as typed; resolution_execution.step_text equals the typed text."]]),
    wi(5108, "Verify re-approving identical steps does not create duplicate execution rows", 2, "Data integrity", "An open incident with a KB recipe.",
      [["Approve the incident with the KB steps unchanged using Approve One Time.", ""], ["Check resolution_execution for the incident.", "One active row per step, no duplicates."]]),
  ],
  stories: [
    { id: 4101, fields: { "System.Id": 4101, "System.WorkItemType": "User Story", "System.Title": "Reuse a Knowledge Base recipe and keep its usage count accurate", "System.State": "Active",
      "System.Description": "<div>As a SWAT engineer, when I resolve an incident with a Knowledge Base recipe, I want the recipe's usage count to go up so the team can see which fixes are reused.</div>",
      "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Approving an incident with the KB steps unchanged increases swat_kb.usage_count by exactly 1.</li><li>Editing the KB steps before approving does not increase the usage count of the old version.</li><li>The Incident Edit page shows \"Knowledge Base vN · used N times\" with the new count after approval.</li><li>Only one active version exists per interface + category.</li></ul>" } },
    { id: 4102, fields: { "System.Id": 4102, "System.WorkItemType": "User Story", "System.Title": "Correct a wrong AI issue category", "System.State": "Active",
      "System.Description": "<div>As a SWAT engineer, I want to reject the AI-predicted issue category and choose the right one, so the incident and the KB recommendation reflect the real cause.</div>",
      "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Rejecting the category requires choosing a corrected category before approval.</li><li>Choosing the corrected category loads the matching KB recommendation, or shows No KB match.</li><li>The corrected category is saved to incidents.issue_category and incident_task_event.</li></ul>" } },
  ],
};

// ---------------------------------------------------------------- operations
async function connect(input) {
  if (input.sample) return { sample: true, org: SAMPLE.org, project: SAMPLE.project, plans: SAMPLE.plans.map(p => ({ id: p.id, name: p.name })) };
  remember(input);
  const s = settings();
  const { data: proj } = await call(s, `/_apis/projects/${encodeURIComponent(s.project)}`);
  const { data } = await call(s, `${P(s)}/_apis/testplan/plans`);
  return { sample: false, org: s.org, project: proj.name || s.project, plans: (data.value || []).map(p => ({ id: p.id, name: p.name })) };
}

async function suites(input, planId) {
  if (input.sample) return (SAMPLE.suites[planId] || []).map(x => ({ id: x.id, name: x.name, parent: x.parentSuite ? x.parentSuite.id : null, count: (SAMPLE.suiteCases[x.id] || []).length }));
  const s = settings();
  const { data } = await call(s, `${P(s)}/_apis/testplan/Plans/${Number(planId)}/suites`);
  return (data.value || []).map(x => ({ id: x.id, name: x.name, parent: x.parentSuite ? x.parentSuite.id : null }));
}

// allFields: a user story's fields differ by process template (Agile/Scrum/CMMI), so read them all instead of naming them
async function workItems(s, ids, allFields = false) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await call(s, `${P(s)}/_apis/wit/workitems?ids=${ids.slice(i, i + 200).join(",")}${allFields ? "" : `&fields=${FIELDS.join(",")}`}`);
    out.push(...(data.value || []));
  }
  return out;
}

// pull test cases: from one suite (and its child suites), a whole plan, or every Test Case work item in the project
async function pull(input) {
  const { planId, suiteId, scope = "suite", suiteName: target } = input;
  if (input.sample) {
    const plan = SAMPLE.plans.find(p => p.id === Number(planId)) || SAMPLE.plans[0];
    const sList = SAMPLE.suites[plan.id];
    const pickSuites = scope === "project" || scope === "plan" ? sList : sList.filter(x => x.id === Number(suiteId) || (x.parentSuite && x.parentSuite.id === Number(suiteId)));
    const cases = [];
    for (const su of pickSuites) for (const id of SAMPLE.suiteCases[su.id] || []) {
      const item = SAMPLE.items.find(x => x.id === id);
      if (item && !cases.some(c => c.externalId === `ADO-${id}`)) cases.push(toCase(item, { sample: true, org: SAMPLE.org, project: SAMPLE.project, planName: plan.name, suiteName: su.name, suite: target || "Azure DevOps" }));
    }
    return { sample: true, cases };
  }
  const s = settings();
  let ids = [], planName = "", suiteName = "";
  if (scope === "project") {
    const { data } = await call(s, `${P(s)}/_apis/wit/wiql?$top=1000`, { method: "POST", body: { query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] = 'Test Case' AND [System.State] <> 'Closed' ORDER BY [System.Id]" } });
    ids = (data.workItems || []).map(w => w.id);
  } else {
    const all = await suites(input, planId);
    const { data: plans } = await call(s, `${P(s)}/_apis/testplan/plans`);
    const plan = (plans.value || []).find(p => p.id === Number(planId));
    planName = plan ? plan.name : `Plan ${planId}`;
    const root = scope === "plan" ? all.filter(x => !x.parent) : all.filter(x => x.id === Number(suiteId));
    const want = new Set(root.map(x => x.id));
    let grew = true;
    while (grew) { grew = false; for (const x of all) if (x.parent && want.has(x.parent) && !want.has(x.id)) { want.add(x.id); grew = true; } }
    suiteName = scope === "plan" ? "" : (all.find(x => x.id === Number(suiteId)) || {}).name || "";
    for (const sid of want) {
      let token = null;
      do {
        const { data, continuation } = await call(s, `${P(s)}/_apis/testplan/Plans/${Number(planId)}/Suites/${sid}/TestCase${token ? `?continuationToken=${encodeURIComponent(token)}` : ""}`);
        for (const tc of data.value || []) if (tc.workItem && !ids.includes(tc.workItem.id)) ids.push(tc.workItem.id);
        token = continuation;
      } while (token && ids.length < 2000);
    }
  }
  const items = await workItems(s, ids);
  return { sample: false, cases: items.map(w => toCase(w, { org: s.org, project: s.project, planName, suiteName, suite: target || "Azure DevOps" })) };
}

// a user story / requirement work item, as plain text for the AI
async function story(input, id) {
  let w;
  if (input.sample) w = SAMPLE.stories.find(x => x.id === Number(id));
  else { const s = settings(); const items = await workItems(s, [Number(id)], true); w = items[0]; }
  if (!w) throw err(`Work item ${id} was not found.`, 404);
  const f = w.fields;
  const crit = f["Microsoft.VSTS.Common.AcceptanceCriteria"] || "";
  const s = input.sample ? SAMPLE : settings();
  return { id: w.id, type: f["System.WorkItemType"], title: f["System.Title"], text: [`${f["System.WorkItemType"] || "Work item"} ${w.id}: ${f["System.Title"]}`, htmlText(f["System.Description"]), crit ? "Acceptance criteria:\n" + htmlText(crit).split("\n").map(l => "- " + l).join("\n") : ""].filter(Boolean).join("\n\n"),
    url: input.sample ? "" : `https://dev.azure.com/${encodeURIComponent(s.org)}/${encodeURIComponent(s.project)}/_workitems/edit/${w.id}`, sample: !!input.sample };
}

const sampleStories = () => SAMPLE.stories.map(s => ({ id: s.id, title: s.fields["System.Title"] }));

module.exports = { connect, suites, pull, story, parseSteps, htmlText, toCase, publicSettings, forget, sampleStories, SAMPLE };
