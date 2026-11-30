// Test Case Catalog: browse, write, edit (with version history), review with AI, import (Excel/CSV, Azure DevOps,
// AI drafts from a requirement), export, and run selected cases with the AI agent.
import { icon } from "../icons.js";
import { api, store, esc, fmtDate, fmtDur, toast, modal, busy, $, $$ } from "../core.js";
import { startJob } from "../jobs.js";

const ORIGIN_ICON = { "Client workbook": "file-spreadsheet", "POC case": "flask-conical", "Manual entry": "pencil", "Excel import": "upload", "Azure DevOps": "cloud", "AI from requirement": "sparkles" };
const ORIGIN_LABEL = { "Manual entry": "Written here" };
const ST_PILL = { passed: ["ok", "check-circle-2", "Passed"], failed: ["bad", "x-circle", "Failed"], review: ["violet", "circle-help", "In review"], skipped: ["", "circle-dot", "Skipped"] };
const STATE = { new: ["ok", "plus", "New"], update: ["info", "pencil", "Update"], same: ["", "check", "Unchanged"], invalid: ["bad", "alert-triangle", "Needs a fix"] };
const canEdit = () => store.role !== "Manager";
const statusPill = s => s === "Draft" ? `<span class="pill warn" title="Drafts are not included in suite runs until a person approves them">${icon("pencil", 12)}Draft</span>` : s === "Retired" ? `<span class="pill">${icon("archive", 12)}Retired</span>` : "";
const fileB64 = f => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = bad; r.readAsDataURL(f); });
let SEL = new Set(); // selected case ids survive re-renders of the table
let F = { q: "", suite: "", priority: "", status: "Active", origin: "", ids: null };
let FLASH = new Set();

export async function cases(view, q) {
  const qs = new URLSearchParams((q || "").replace(/^\?/, ""));
  if (qs.get("ids")) { const ids = qs.get("ids").split(","); F = { q: "", suite: "", priority: "", status: "", origin: "", ids: new Set(ids) }; FLASH = new Set(ids); }
  const [all, meta] = await Promise.all([api("/api/qa/catalog?all=1"), api("/api/qa/catalog/meta")]);
  const st = meta.stats;
  const nWorkbook = st.byOrigin["Client workbook"] || 0;
  view.innerHTML = `
  <div class="page-head"><div><h1>Test case catalog</h1>
    <p>${st.total} active test cases: ${nWorkbook} from the client's TS_REGRESSION workbook, the rest added here. Every case can be run by the AI agent as it is written now.
      <a href="#" id="tc-ddl" class="nowrap">${icon("database", 13)} Where the cases are stored</a></p></div>
    <div class="row">
      <div class="menu-wrap"><button class="btn" data-menu="tc-imp" ${canEdit() ? "" : "disabled"} aria-haspopup="true">${icon("upload", 15)}Import${icon("chevron-down", 14)}</button>
        <div class="menu" id="tc-imp" role="menu" hidden>
          <button role="menuitem" data-import="excel">${icon("file-spreadsheet", 16)}<span><b>Excel or CSV file</b><small>The client workbook or any sheet with Title, Steps and Expected Result</small></span></button>
          <button role="menuitem" data-import="ado">${icon("cloud", 16)}<span><b>Azure DevOps Test Plans</b><small>Pull a plan or suite; each case links back to its work item</small></span></button>
          <button role="menuitem" data-import="ai">${icon("sparkles", 16)}<span><b>Draft from a requirement with AI</b><small>Paste a user story or pick one from Azure DevOps</small></span></button>
        </div></div>
      <div class="menu-wrap"><button class="btn" data-menu="tc-exp" aria-haspopup="true">${icon("download", 15)}Export${icon("chevron-down", 14)}</button>
        <div class="menu" id="tc-exp" role="menu" hidden>
          <a role="menuitem" href="/api/qa/catalog/export.xlsx" data-exp="xlsx">${icon("file-spreadsheet", 16)}<span><b>Excel, one row per case</b><small>Edit it and import it again</small></span></a>
          <a role="menuitem" href="/api/qa/catalog/export.xlsx?layout=client" data-exp="client">${icon("file-spreadsheet", 16)}<span><b>Excel, client workbook layout</b><small>One sheet per suite, one row per step</small></span></a>
          <a role="menuitem" href="/api/qa/catalog/export.csv" data-exp="csv">${icon("file-text", 16)}<span><b>CSV</b><small>For Azure DevOps bulk import or other tools</small></span></a>
          <a role="menuitem" href="/api/qa/catalog/template.xlsx">${icon("file-down", 16)}<span><b>Empty template</b><small>For testers writing cases offline</small></span></a>
        </div></div>
      <button class="btn primary" id="tc-new" ${canEdit() ? "" : "disabled"}>${icon("plus", 15)}New test case</button>
    </div></div>

  <div class="tc-sources" role="group" aria-label="Filter by where the case came from">
    ${Object.entries(st.byOrigin).map(([o, n]) => `<button class="tc-src ${F.origin === o ? "on" : ""} ${n ? "" : "zero"}" data-origin="${esc(o)}" aria-pressed="${F.origin === o}">${icon(ORIGIN_ICON[o] || "list", 16)}<span class="tc-src-n">${n}</span><span class="tc-src-l">${esc(ORIGIN_LABEL[o] || o)}</span></button>`).join("")}
  </div>

  <div class="card">
    <div class="tc-toolbar">
      <div class="tc-search">${icon("search", 15)}<input class="input" id="tc-q" placeholder="Search id, title, step or expected result" value="${esc(F.q)}" aria-label="Search test cases"></div>
      <select class="input sm" id="tc-suite" aria-label="Suite"><option value="">All suites</option>${meta.suites.map(s => `<option ${F.suite === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
      <select class="input sm" id="tc-prio" aria-label="Priority"><option value="">Any priority</option>${meta.priorities.map(s => `<option ${F.priority === s ? "selected" : ""}>${s}</option>`).join("")}</select>
      <select class="input sm" id="tc-status" aria-label="Status"><option value="Active" ${F.status === "Active" ? "selected" : ""}>Active</option><option value="Draft" ${F.status === "Draft" ? "selected" : ""}>Drafts (${st.byStatus.Draft || 0})</option><option value="Retired" ${F.status === "Retired" ? "selected" : ""}>Retired (${st.byStatus.Retired || 0})</option><option value="" ${F.status === "" ? "selected" : ""}>All statuses</option></select>
      ${F.ids ? `<span class="pill info">${icon("filter", 12)}Showing the ${F.ids.size} case${F.ids.size === 1 ? "" : "s"} just imported <button class="linkish" id="tc-allcases" style="margin-left:6px;color:var(--brand)">Show all</button></span>` : ""}
      <span class="spacer"></span><span class="small muted" id="tc-count"></span>
    </div>
    <div class="tc-selbar" id="tc-selbar" hidden></div>
    <div class="table-wrap"><table class="tbl tc-table" data-testid="catalog-table"><thead><tr>
      <th class="tc-chk"><input type="checkbox" id="tc-all" aria-label="Select all shown"></th><th>Case</th><th>Title</th><th>Suite</th><th>Priority</th><th class="num">Steps</th><th>Source</th><th class="num">Ver.</th><th>Latest result</th></tr></thead>
      <tbody id="tc-body"></tbody></table></div>
  </div>`;

  const byId = Object.fromEntries(all.map(c => [c.caseId, c]));
  const shown = () => all.filter(c => (!F.ids || F.ids.has(c.caseId)) && (!F.status || c.status === F.status) && (!F.suite || c.suite === F.suite) && (!F.priority || c.priority === F.priority) && (!F.origin || c.origin === F.origin)
    && (!F.q || [c.caseId, c.clientRef, c.title, c.expected, c.area, ...c.steps].join(" ").toLowerCase().includes(F.q.toLowerCase())));
  const latest = id => meta.latest[id];
  const paint = () => {
    const rows = shown();
    $("#tc-count").textContent = `${rows.length} of ${all.filter(c => c.status !== "Retired").length}`;
    $("#tc-body").innerHTML = rows.length ? rows.map(c => { const L = latest(c.caseId), p = L && ST_PILL[L.status];
      return `<tr class="clickable ${FLASH.has(c.caseId) ? "tc-flash" : ""} ${c.status === "Retired" ? "tc-retired" : ""}" data-id="${c.caseId}" tabindex="0">
        <td class="tc-chk" data-stop><input type="checkbox" ${SEL.has(c.caseId) ? "checked" : ""} aria-label="Select ${c.caseId}"></td>
        <td class="mono nowrap">${c.caseId}${c.clientRef && c.clientRef !== c.caseId ? `<div class="small muted">${esc(c.clientRef)}</div>` : ""}</td>
        <td><div class="tc-title">${esc(c.title)} ${statusPill(c.status)}</div>${c.area ? `<div class="small muted">${esc(c.area)}</div>` : ""}</td>
        <td class="nowrap">${esc(c.suite)}</td><td><span class="tc-prio tc-prio-${c.priority.toLowerCase()}">${c.priority}</span></td><td class="num">${c.steps.length}</td>
        <td class="nowrap small">${icon(ORIGIN_ICON[c.origin] || "list", 14)} ${esc(ORIGIN_LABEL[c.origin] || c.origin)}${c.externalUrl ? ` <a href="${esc(c.externalUrl)}" target="_blank" rel="noopener" data-stop title="Open work item ${esc(c.externalId)} in Azure DevOps">${icon("external-link", 13)}</a>` : ""}</td>
        <td class="num">v${c.version}</td>
        <td class="nowrap">${p ? `<a class="pill ${p[0]}" data-stop href="#/qa/runs/${esc(L.runId)}/${L.idx}${L.ai ? "/trace" : ""}" title="${esc(L.runId)}, ${fmtDate(L.at)}">${icon(p[1], 13)}${p[2]}${L.ai ? ' <span class="tc-ai">AI</span>' : ""}</a>` : `<span class="muted small">Not run</span>`}</td></tr>`; }).join("")
      : `<tr><td colspan="9"><div class="empty-state">${icon("search", 24)}<p>No test case matches these filters.</p><button class="btn sm" id="tc-clear">Clear filters</button></div></td></tr>`;
    $$("#tc-body tr[data-id]").forEach(tr => {
      tr.onclick = e => { if (e.target.closest("[data-stop]")) return; openCase(tr.dataset.id); };
      tr.onkeydown = e => { if (e.key === "Enter") openCase(tr.dataset.id); };
      tr.querySelector("input[type=checkbox]").onchange = e => { e.target.checked ? SEL.add(tr.dataset.id) : SEL.delete(tr.dataset.id); selbar(); };
    });
    const cl = $("#tc-clear"); if (cl) cl.onclick = () => { F = { q: "", suite: "", priority: "", status: "Active", origin: "" }; cases(view); };
    $("#tc-all").checked = rows.length > 0 && rows.every(c => SEL.has(c.caseId));
    selbar();
  };
  const selbar = () => {
    const ids = [...SEL].filter(id => byId[id]);
    const bar = $("#tc-selbar");
    bar.hidden = !ids.length;
    if (!ids.length) return;
    bar.innerHTML = `<b>${ids.length} selected</b><button class="btn sm primary" id="tc-run" ${canEdit() ? "" : "disabled"}>${icon("play", 14)}Run with AI</button>
      <a class="btn sm" href="/api/qa/catalog/export.xlsx?ids=${encodeURIComponent(ids.join(","))}">${icon("download", 14)}Export selected</a>
      ${ids.some(id => byId[id].status === "Draft") && canEdit() ? `<button class="btn sm" id="tc-approve">${icon("check", 14)}Approve drafts for runs</button>` : ""}
      <button class="btn sm" id="tc-unsel">Clear selection</button>`;
    $("#tc-run").onclick = () => runDialog(ids.map(id => byId[id]));
    $("#tc-unsel").onclick = () => { SEL.clear(); paint(); };
    const ap = $("#tc-approve"); if (ap) ap.onclick = () => busy(ap, async () => { for (const id of ids.filter(i => byId[i].status === "Draft")) await api("/api/qa/catalog/" + id, { method: "PUT", body: { case: { status: "Active" }, note: "Draft approved for runs" } }); toast("Drafts approved: they now run with their suites"); cases(view); });
  };

  // filters
  let t = 0;
  $("#tc-q").oninput = e => { clearTimeout(t); t = setTimeout(() => { F.q = e.target.value; paint(); }, 120); };
  $("#tc-suite").onchange = e => { F.suite = e.target.value; paint(); };
  $("#tc-prio").onchange = e => { F.priority = e.target.value; paint(); };
  $("#tc-status").onchange = e => { F.status = e.target.value; paint(); };
  $$(".tc-src").forEach(b => b.onclick = () => { F.origin = F.origin === b.dataset.origin ? "" : b.dataset.origin; $$(".tc-src").forEach(x => { x.classList.toggle("on", x.dataset.origin === F.origin); x.setAttribute("aria-pressed", x.dataset.origin === F.origin); }); paint(); });
  $("#tc-all").onchange = e => { shown().forEach(c => e.target.checked ? SEL.add(c.caseId) : SEL.delete(c.caseId)); paint(); };
  // menus
  $$("[data-menu]").forEach(b => b.onclick = e => { e.stopPropagation(); const m = $("#" + b.dataset.menu); const open = m.hidden; $$(".menu").forEach(x => x.hidden = true); m.hidden = !open; if (open) (m.querySelector("button,a") || {}).focus?.(); });
  if (!window.__tcMenus) { window.__tcMenus = 1; document.addEventListener("click", closeMenus); document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenus(); }); }
  $$("[data-import]").forEach(b => b.onclick = () => { closeMenus(); importWizard(b.dataset.import, meta, () => cases(view)); });
  $("#tc-new").onclick = () => editor(null, meta, c => { FLASH = new Set([c.caseId]); cases(view); });
  $("#tc-ddl").onclick = e => { e.preventDefault(); modal("Where the test cases are stored", `<div class="card-body tc-ddl">
      <p>The catalog is a database table, not a file. The app, the scripted Playwright suite and the AI agent all read from it, so an edit made here is what the next run uses.</p>
      <div class="grid g2"><div><h3>${icon("database", 15)} In this POC</h3><p class="small">SQLite: <span class="mono">${esc(meta.file)}</span>, tables <span class="mono">test_cases</span> (current version) and <span class="mono">test_case_versions</span> (every earlier version: who changed what, when and why).</p></div>
      <div><h3>${icon("cloud", 15)} On the Google stack</h3><p class="small">The same two tables in a BigQuery dataset. Only the store module changes; screens and runners stay as they are.</p></div></div>
      <pre class="mono tc-pre">${esc(meta.ddl)}</pre>
      ${canEdit() ? `<div class="row" style="margin-top:12px"><span class="small muted">Demo reset: put the catalog back to the client workbook (removes cases added here and all edit history).</span><span class="spacer"></span><button class="btn sm danger" id="tc-reset">${icon("rotate-ccw", 14)}Restore client baseline</button></div>` : ""}</div>`);
    const r = $("#tc-reset"); if (r) r.onclick = () => busy(r, async () => { if (!confirm("Restore the catalog to the client workbook? Cases added here and all edit history are removed.")) return; await api("/api/qa/catalog/reset", { method: "POST", body: {} }); document.getElementById("modal").innerHTML = ""; toast("Catalog restored to the client workbook"); SEL.clear(); cases(view); }); };

  const ac = $("#tc-allcases"); if (ac) ac.onclick = () => { F.ids = null; F.status = "Active"; location.hash = "#/qa/cases"; };
  const openCase = id => drawer(id, meta, () => cases(view));
  paint();
  if (FLASH.size) setTimeout(() => FLASH.clear(), 2500);
  if (qs.get("open")) openCase(qs.get("open"));
}
function closeMenus() { $$(".menu").forEach(x => x.hidden = true); }

// ------------------------------------------------------------------ case drawer: details, AI review, history
function drawerShell(title, body) {
  let root = document.getElementById("drawer");
  if (!root) { root = document.createElement("div"); root.id = "drawer"; document.body.appendChild(root); }
  root.innerHTML = `<div class="drawer-scrim" data-close></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(title)}">${body}</aside>`;
  const close = () => { root.innerHTML = ""; document.removeEventListener("keydown", onKey); };
  const onKey = e => { if (e.key === "Escape" && !document.getElementById("modal").innerHTML) close(); };
  document.addEventListener("keydown", onKey);
  root.querySelectorAll("[data-close]").forEach(b => b.onclick = close);
  setTimeout(() => (root.querySelector(".drawer [data-focus]") || root.querySelector(".drawer button"))?.focus(), 30);
  return { root: root.querySelector(".drawer"), close };
}
window.addEventListener("hashchange", () => { const d = document.getElementById("drawer"); if (d) d.innerHTML = ""; closeMenus(); });

async function drawer(id, meta, refresh, tab = "details") {
  const c = await api("/api/qa/catalog/" + id);
  const L = meta.latest[id];
  const { root, close } = drawerShell(c.title, `
    <header class="drawer-head"><div><div class="mono small muted">${c.caseId}${c.clientRef && c.clientRef !== c.caseId ? ` · ${esc(c.clientRef)}` : ""} · v${c.version}</div><h2>${esc(c.title)} ${statusPill(c.status)}</h2></div><button class="icon-btn" data-close aria-label="Close">${icon("x", 18)}</button></header>
    <nav class="tabs drawer-tabs" role="tablist">${[["details", "Details"], ["review", "Review with AI"], ["history", `History (${c.history.length})`]].map(([k, t]) => `<button role="tab" class="tab ${tab === k ? "active" : ""}" data-tab="${k}" aria-selected="${tab === k}">${t}</button>`).join("")}</nav>
    <div class="drawer-body" id="dr-body"></div>
    <footer class="drawer-foot">${canEdit() ? `<button class="btn primary" id="dr-edit">${icon("pencil", 15)}Edit</button><button class="btn" id="dr-run" ${c.status === "Retired" ? "disabled" : ""}>${icon("play", 15)}Run with AI</button>
      ${c.status === "Draft" ? `<button class="btn" id="dr-approve">${icon("check", 15)}Approve for runs</button>` : ""}<span class="spacer"></span>
      <button class="btn ${c.status === "Retired" ? "" : "danger"}" id="dr-retire">${icon(c.status === "Retired" ? "rotate-ccw" : "archive", 15)}${c.status === "Retired" ? "Restore" : "Retire"}</button>` : `<span class="small muted">Managers have view-only access.</span>`}</footer>`);
  const body = $("#dr-body", root);
  const tabs = {
    details: () => {
      body.innerHTML = `<dl class="dr-meta">
          <div><dt>Suite</dt><dd>${esc(c.suite)}</dd></div><div><dt>Area</dt><dd>${esc(c.area || "—")}</dd></div><div><dt>Priority</dt><dd><span class="tc-prio tc-prio-${c.priority.toLowerCase()}">${c.priority}</span></dd></div><div><dt>Role</dt><dd>${esc(c.role)}</dd></div>
          <div class="wide"><dt>Source</dt><dd>${icon(ORIGIN_ICON[c.origin] || "list", 14)} ${esc(ORIGIN_LABEL[c.origin] || c.origin)}${c.source ? `<span class="muted">, ${esc(c.source)}</span>` : ""}${c.externalUrl ? `<br><a href="${esc(c.externalUrl)}" target="_blank" rel="noopener">${icon("external-link", 13)} Open ${esc(c.externalId)} in Azure DevOps</a>` : c.externalId ? `<br><span class="muted">${esc(c.externalId)} (sample project, no live link)</span>` : ""}${c.requirementRef ? `<br>${icon("link", 13)} Requirement: ${esc(c.requirementRef)}` : ""}</dd></div>
        </dl>
        ${c.preconditions ? `<h3 class="dr-h">Preconditions and test data</h3><p class="dr-p">${esc(c.preconditions)}</p>` : `<h3 class="dr-h">Preconditions and test data</h3><p class="dr-p muted">None stated. The AI agent picks suitable test data; <a href="#" data-go-review>Review with AI</a> can suggest what to state.</p>`}
        <h3 class="dr-h">Steps</h3><ol class="dr-steps">${c.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>
        <h3 class="dr-h">Expected result</h3><p class="dr-p dr-expected">${esc(c.expected)}</p>
        <h3 class="dr-h">Latest run</h3>${L ? `<p class="dr-p"><a class="pill ${ST_PILL[L.status][0]}" href="#/qa/runs/${esc(L.runId)}/${L.idx}">${icon(ST_PILL[L.status][1], 13)}${ST_PILL[L.status][2]}</a> in <a href="#/qa/runs/${esc(L.runId)}">${esc(L.runId)}</a>, ${fmtDate(L.at)}${L.ai ? ` · ${fmtDur(L.wallMs)}${L.costUsd != null ? `, $${L.costUsd.toFixed(3)} of AI` : ""} · <a href="#/qa/runs/${esc(L.runId)}/${L.idx}/trace">${icon("route", 13)} AI trace</a>` : ""}</p>` : `<p class="dr-p muted">Not run yet.</p>`}
        <p class="small muted dr-updated">Last changed by ${esc(c.updatedBy)}, ${fmtDate(c.updatedAt)}.</p>`;
      const g = body.querySelector("[data-go-review]"); if (g) g.onclick = e => { e.preventDefault(); show("review"); };
    },
    review: () => {
      body.innerHTML = `<div class="ai-intro">${icon("sparkles", 18)}<div><b>Ask Gemini to review this case</b><p class="small muted">It checks the case against the EIM 360 application guide: clear steps, named test data, an observable expected result (UI and database), and whether the AI agent could run it without guessing. It suggests a corrected version; nothing changes until you apply it.</p></div></div>
        <button class="btn primary" id="dr-ai" ${canEdit() ? "" : "disabled"}>${icon("sparkles", 15)}Review with AI</button><div id="dr-ai-out"></div>`;
      $("#dr-ai", body).onclick = e => busy(e.currentTarget, async () => {
        const out = $("#dr-ai-out", body);
        out.innerHTML = `<div class="ai-wait">${icon("loader", 16)} Gemini is reviewing ${c.caseId}…</div>`;
        try { const r = await api("/api/qa/catalog/ai-review", { method: "POST", body: { caseId: c.caseId } }); out.innerHTML = reviewHtml(c, r); wireReview(out, c, r); }
        catch (err) { out.innerHTML = `<div class="callout bad-callout">${icon("alert-triangle", 15)} ${esc(err.message)}</div>`; }
      });
    },
    history: () => {
      body.innerHTML = `<ol class="dr-hist">${c.history.map((h, i) => { const prev = c.history[i + 1]; const d = prev ? diffFields(prev.snapshot, h.snapshot) : [];
        return `<li><div class="dr-hist-head"><b>v${h.version}</b> <span>${esc(h.note)}</span></div><div class="small muted">${esc(h.by)}, ${fmtDate(h.at)}</div>
          ${d.length ? `<details class="dr-diff"><summary class="small">What changed (${d.map(x => x.label).join(", ")})</summary>${d.map(x => `<div class="dr-diff-f"><div class="small muted">${x.label}</div>${x.html}</div>`).join("")}</details>` : ""}</li>`; }).join("")}</ol>`;
    },
  };
  const show = k => { tab = k; $$(".drawer-tabs .tab", root).forEach(b => { b.classList.toggle("active", b.dataset.tab === k); b.setAttribute("aria-selected", b.dataset.tab === k); }); tabs[k](); };
  $$(".drawer-tabs .tab", root).forEach(b => b.onclick = () => show(b.dataset.tab));
  show(tab);
  if (!canEdit()) return;
  $("#dr-edit", root).onclick = () => { close(); editor(c, meta, () => { refresh(); drawer(id, meta, refresh); }); };
  $("#dr-run", root).onclick = () => runDialog([c]);
  const ap = $("#dr-approve", root); if (ap) ap.onclick = () => busy(ap, async () => { await api("/api/qa/catalog/" + id, { method: "PUT", body: { case: { status: "Active" }, note: "Draft approved for runs" } }); toast(`${id} approved: it now runs with its suite`); refresh(); drawer(id, meta, refresh); });
  $("#dr-retire", root).onclick = e => busy(e.currentTarget, async () => {
    const to = c.status === "Retired" ? "Active" : "Retired";
    await api("/api/qa/catalog/" + id, { method: "PUT", body: { case: { status: to }, note: to === "Retired" ? "Retired (kept in history, no longer run)" : "Restored" } });
    toast(to === "Retired" ? `${id} retired: it is no longer run` : `${id} restored`); refresh(); drawer(id, meta, refresh);
  });

  function reviewHtml(c, r) {
    const s = r.suggested || {};
    const same = JSON.stringify([s.title, s.preconditions, s.steps, s.expected]) === JSON.stringify([c.title, c.preconditions, c.steps, c.expected]);
    const score = Math.max(0, Math.min(100, Number(r.score) || 0));
    return `<div class="ai-res">
      <div class="ai-score"><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="18" class="ai-ring-bg"/><circle cx="22" cy="22" r="18" class="ai-ring ${score >= 80 ? "good" : score >= 60 ? "mid" : "low"}" stroke-dasharray="${(score / 100 * 113).toFixed(1)} 113"/></svg><b>${score}</b></div>
      <div><div class="ai-verdict">${esc(r.verdict || "")}</div><p class="small" style="margin:2px 0 0">${esc(r.summary || "")}</p></div></div>
      <ul class="ai-checks">${(r.checks || []).map(k => `<li class="${k.ok ? "ok" : "no"}">${icon(k.ok ? "check-circle-2" : "circle-alert", 15)}<b>${esc(k.name)}</b><span>${esc(k.note || "")}</span></li>`).join("")}</ul>
      ${(r.issues || []).length ? `<h3 class="dr-h">What to fix</h3><ul class="ai-issues">${r.issues.map(i => `<li><span class="pill ${i.severity === "High" ? "bad" : i.severity === "Medium" ? "warn" : ""}">${esc(i.severity)}</span> <b>${esc(i.field)}</b>: ${esc(i.problem)}<div class="small muted">${esc(i.fix)}</div></li>`).join("")}</ul>` : ""}
      <h3 class="dr-h">Suggested version ${same ? `<span class="pill ok">no change needed</span>` : ""}</h3>
      ${same ? "" : `<div class="ai-diff">${diffFields(c, { ...c, ...s, steps: Array.isArray(s.steps) ? s.steps : c.steps }).map(x => `<div class="dr-diff-f"><div class="small muted">${x.label}</div>${x.html}</div>`).join("")}</div>
      ${(r.changes || []).length ? `<ul class="small ai-changes">${r.changes.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      <div class="row" style="margin-top:12px"><button class="btn primary" id="ai-apply">${icon("check", 15)}Apply as v${c.version + 1}</button><button class="btn" id="ai-edit">${icon("pencil", 15)}Edit before applying</button></div>`}
      <p class="small muted" style="margin-top:12px">${esc(r.provider || "")} ${esc(r.model || "")} · ${r.usage ? (r.usage.input + r.usage.output).toLocaleString() : "?"} tokens · ${r.costUsd != null ? "$" + r.costUsd.toFixed(4) : "cost n/a"} · ${((r.latencyMs || 0) / 1000).toFixed(1)} s</p>`;
  }
  function wireReview(out, c, r) {
    const s = r.suggested || {};
    const next = { title: s.title || c.title, preconditions: s.preconditions ?? c.preconditions, steps: Array.isArray(s.steps) && s.steps.length ? s.steps : c.steps, expected: s.expected || c.expected };
    const a = $("#ai-apply", out); if (a) a.onclick = () => busy(a, async () => { await api("/api/qa/catalog/" + c.caseId, { method: "PUT", body: { case: next, note: `AI review suggestion applied by ${store.user}` } }); toast(`${c.caseId} updated to v${c.version + 1}`); refresh(); drawer(c.caseId, meta, refresh, "history"); });
    const e = $("#ai-edit", out); if (e) e.onclick = () => { close(); editor({ ...c, ...next }, meta, () => { refresh(); drawer(c.caseId, meta, refresh); }, "AI review suggestion, edited by " + store.user); };
  }
}

// field-by-field differences, with removed/added text marked
function diffFields(a, b) {
  const F = [["title", "Title"], ["preconditions", "Preconditions"], ["steps", "Steps"], ["expected", "Expected result"], ["priority", "Priority"], ["suite", "Suite"], ["area", "Area"], ["status", "Status"]];
  return F.filter(([k]) => JSON.stringify(a[k] ?? "") !== JSON.stringify(b[k] ?? "")).map(([k, label]) => {
    if (k === "steps") {
      const A = a.steps || [], B = b.steps || [];
      return { label, html: `<ol class="dr-steps diff">${B.map((s, i) => A[i] === s ? `<li>${esc(s)}</li>` : `<li>${A[i] ? `<del>${esc(A[i])}</del>` : ""}<ins>${esc(s)}</ins></li>`).join("")}${A.slice(B.length).map(s => `<li><del>${esc(s)}</del></li>`).join("")}</ol>` };
    }
    return { label, html: `<div class="dr-p">${a[k] ? `<del>${esc(a[k])}</del> ` : ""}<ins>${esc(b[k] || "(empty)")}</ins></div>` };
  });
}

// ------------------------------------------------------------------ editor (new / edit)
function editor(c, meta, done, presetNote) {
  const isNew = !c || !c.caseId;
  const v = c || { title: "", suite: meta.suites.includes("Regression") ? "Regression" : meta.suites[0], area: "", priority: "Medium", role: "SWAT", preconditions: "", steps: ["", ""], expected: "", status: "Active", clientRef: "" };
  const { root, close } = drawerShell(isNew ? "New test case" : "Edit " + c.caseId, `
    <header class="drawer-head"><div><div class="mono small muted">${isNew ? "New case: the id is assigned on save" : `${c.caseId} · saving creates v${c.version + 1}`}</div><h2>${isNew ? "New test case" : "Edit test case"}</h2></div><button class="icon-btn" data-close aria-label="Close">${icon("x", 18)}</button></header>
    <form class="drawer-body ed" id="ed" novalidate>
      <div class="field"><label for="ed-title">Title <span class="req">*</span></label><input class="input" id="ed-title" name="title" value="${esc(v.title)}" placeholder="Verify …" data-focus maxlength="200"><div class="err" data-err="title"></div></div>
      <div class="ed-grid">
        <div class="field"><label for="ed-suite">Suite <span class="req">*</span></label><select class="input" id="ed-suite" name="suite">${meta.suites.map(s => `<option ${s === v.suite ? "selected" : ""}>${esc(s)}</option>`).join("")}<option value="__new">New suite…</option></select><input class="input" id="ed-suite-new" placeholder="Suite name" hidden maxlength="60"><div class="err" data-err="suite"></div></div>
        <div class="field"><label for="ed-area">Area</label><input class="input" id="ed-area" name="area" value="${esc(v.area)}" list="ed-areas" maxlength="80"><datalist id="ed-areas">${meta.areas.map(a => `<option>${esc(a)}</option>`).join("")}</datalist></div>
        <div class="field"><label>Priority</label><div class="seg" role="radiogroup" aria-label="Priority">${meta.priorities.map(p => `<label class="seg-opt"><input type="radio" name="priority" value="${p}" ${v.priority === p ? "checked" : ""}>${p}</label>`).join("")}</div></div>
        <div class="field"><label for="ed-role">Runs as</label><select class="input" id="ed-role" name="role">${meta.roles.map(r => `<option ${v.role === r ? "selected" : ""}>${r}</option>`).join("")}</select></div>
        <div class="field"><label for="ed-ref">Client ref</label><input class="input" id="ed-ref" name="clientRef" value="${esc(v.clientRef || "")}" placeholder="e.g. TC_31" maxlength="40"></div>
        <div class="field"><label for="ed-status">Status</label><select class="input" id="ed-status" name="status"><option value="Active" ${v.status === "Active" ? "selected" : ""}>Active: runs with its suite</option><option value="Draft" ${v.status === "Draft" ? "selected" : ""}>Draft: not run until approved</option>${!isNew ? `<option value="Retired" ${v.status === "Retired" ? "selected" : ""}>Retired</option>` : ""}</select></div>
      </div>
      <div class="field"><label for="ed-pre">Preconditions and test data</label><textarea class="input" id="ed-pre" name="preconditions" rows="2" maxlength="1000" placeholder="e.g. An open incident with an AI prediction and a Knowledge Base recipe">${esc(v.preconditions)}</textarea></div>
      <div class="field"><label>Steps <span class="req">*</span> <span class="muted small" style="font-weight:400">one action per step; pasting several lines splits them</span></label><ol class="ed-steps" id="ed-steps"></ol><button type="button" class="btn sm" id="ed-add">${icon("plus", 14)}Add step</button><div class="err" data-err="steps"></div></div>
      <div class="field"><label for="ed-exp">Expected result <span class="req">*</span></label><textarea class="input" id="ed-exp" name="expected" rows="3" maxlength="1500" placeholder="What the tester should see in the app, and in which table/column where it applies">${esc(v.expected)}</textarea><div class="err" data-err="expected"></div></div>
      ${isNew ? "" : `<div class="field"><label for="ed-note">Why this change</label><input class="input" id="ed-note" maxlength="300" value="${esc(presetNote || "")}" placeholder="e.g. Step 3 renamed after the release 2.5 UI change"></div>`}
    </form>
    <footer class="drawer-foot"><button class="btn primary" id="ed-save">${icon("save", 15)}${isNew ? "Create test case" : `Save as v${c.version + 1}`}</button><button class="btn" data-close>Cancel</button><span class="spacer"></span><span class="small muted" id="ed-msg"></span></footer>`);
  let steps = v.steps.length ? [...v.steps] : [""];
  const list = $("#ed-steps", root);
  const draw = (focus) => {
    list.innerHTML = steps.map((s, i) => `<li><span class="ed-n">${i + 1}</span><textarea class="input" rows="1" data-i="${i}" maxlength="500" aria-label="Step ${i + 1}">${esc(s)}</textarea>
      <span class="ed-st-act"><button type="button" class="icon-btn" data-up="${i}" aria-label="Move step ${i + 1} up" ${i ? "" : "disabled"}>${icon("arrow-up", 15)}</button><button type="button" class="icon-btn" data-down="${i}" aria-label="Move step ${i + 1} down" ${i < steps.length - 1 ? "" : "disabled"}>${icon("arrow-down", 15)}</button><button type="button" class="icon-btn" data-del="${i}" aria-label="Delete step ${i + 1}" ${steps.length > 1 ? "" : "disabled"}>${icon("trash-2", 15)}</button></span></li>`).join("");
    $$("textarea", list).forEach(ta => {
      const fit = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 2 + "px"; }; fit();
      ta.oninput = () => { steps[ta.dataset.i] = ta.value; fit(); };
      ta.onpaste = e => { const t = (e.clipboardData || window.clipboardData).getData("text"); const parts = t.split(/\r?\n/).map(x => x.replace(/^\s*\d+[.)]\s*/, "").trim()).filter(Boolean); if (parts.length > 1) { e.preventDefault(); const i = Number(ta.dataset.i); steps.splice(i, steps[i] ? 1 : 1, ...(steps[i] ? [steps[i], ...parts] : parts)); draw(i + parts.length - 1); } };
      ta.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); const i = Number(ta.dataset.i); steps.splice(i + 1, 0, ""); draw(i + 1); } };
    });
    $$("[data-up]", list).forEach(b => b.onclick = () => { const i = Number(b.dataset.up); [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; draw(i - 1); });
    $$("[data-down]", list).forEach(b => b.onclick = () => { const i = Number(b.dataset.down); [steps[i + 1], steps[i]] = [steps[i], steps[i + 1]]; draw(i + 1); });
    $$("[data-del]", list).forEach(b => b.onclick = () => { steps.splice(Number(b.dataset.del), 1); draw(Math.max(0, Number(b.dataset.del) - 1)); });
    if (focus != null) list.querySelector(`textarea[data-i="${focus}"]`)?.focus();
  };
  draw();
  $("#ed-add", root).onclick = () => { steps.push(""); draw(steps.length - 1); };
  $("#ed-suite", root).onchange = e => { $("#ed-suite-new", root).hidden = e.target.value !== "__new"; if (e.target.value === "__new") $("#ed-suite-new", root).focus(); };
  $("#ed-save", root).onclick = e => busy(e.currentTarget, async () => {
    const f = $("#ed", root);
    const suite = f.suite.value === "__new" ? $("#ed-suite-new", root).value.trim() : f.suite.value;
    const body = { title: f.title.value, suite, area: f.area.value, priority: (f.querySelector("input[name=priority]:checked") || {}).value || "Medium", role: f.role.value, clientRef: f.clientRef.value, status: f.status.value, preconditions: f.preconditions.value, steps: steps.map(s => s.trim()).filter(Boolean), expected: f.expected.value };
    $$("[data-err]", root).forEach(x => x.textContent = ""); $$(".input.invalid", root).forEach(x => x.classList.remove("invalid"));
    try {
      const r = isNew ? await api("/api/qa/catalog", { method: "POST", body }) : await api("/api/qa/catalog/" + c.caseId, { method: "PUT", body: { case: body, note: ($("#ed-note", root) || {}).value } });
      close();
      toast(isNew ? `${r.caseId} created` : r.unchanged ? "No changes to save" : `${r.caseId} saved as v${r.version}`);
      done(r);
    } catch (err) {
      Object.entries(err.errors || {}).forEach(([k, m]) => { const el = root.querySelector(`[data-err="${k}"]`); if (el) el.textContent = m; const inp = root.querySelector(`[name="${k}"]`); if (inp) inp.classList.add("invalid"); });
      $("#ed-msg", root).textContent = err.message;
      root.querySelector(".invalid, [data-err]:not(:empty)")?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  });
}

// ------------------------------------------------------------------ run with AI
async function runDialog(list) {
  const value = await api("/api/qa/value").catch(() => null);
  const R = value && value.run;
  const caseSec = R && R.perCase.length ? R.perCase.reduce((a, p) => a + p.wallMs, 0) / R.perCase.length / 1000 : 28, perUsd = R ? R.costUsd / R.cases : 0.06;
  const n = list.length, drafts = list.filter(c => c.status === "Draft").length;
  // parallel: ceil(n / 4) waves of one case each; headed: one case at a time
  const est = headed => Math.round((headed ? n : Math.ceil(n / Math.min(4, n))) * caseSec + 12);
  modal("Run with AI", `<div class="card-body run-dlg">
    <p>Gemini reads each case, drives Chrome through Playwright, checks the page and the database, and gives a verdict with evidence. Each case runs on a fresh copy of the app and data.</p>
    <ul class="run-list">${list.slice(0, 8).map(c => `<li><span class="mono">${c.caseId}</span> ${esc(c.title)} ${statusPill(c.status)}</li>`).join("")}${n > 8 ? `<li class="muted">and ${n - 8} more</li>` : ""}</ul>
    ${drafts ? `<div class="callout" style="margin:10px 0">${icon("info", 14)} ${drafts} draft case${drafts === 1 ? "" : "s"} will run because you chose ${drafts === 1 ? "it" : "them"}. Drafts are not part of suite runs until approved.</div>` : ""}
    <div class="run-est" id="run-est"></div>
    <label class="run-opt"><input type="checkbox" id="run-headed"> Show the browser while it runs (one case at a time, good for a live demo)</label>
    <label class="run-opt">Use this incident <input class="input sm" id="run-inc" placeholder="optional, e.g. INCTSK0709519" style="width:220px"> <span class="small muted">otherwise Gemini picks suitable test data</span></label>
    <div class="row" style="margin-top:14px"><button class="btn primary" id="run-go">${icon("play", 15)}Start the AI run</button><button class="btn" data-close>Cancel</button></div></div>`);
  const paintEst = () => { $("#run-est").innerHTML = `<div><b>≈ ${fmtDur(est($("#run-headed").checked) * 1000)}</b><span>estimated run time${$("#run-headed").checked ? ", one case at a time" : `, ${Math.min(4, n)} browser${n === 1 ? "" : "s"} in parallel`}</span></div><div><b>≈ $${(n * perUsd).toFixed(2)}</b><span>estimated AI cost${R ? ` (measured average $${perUsd.toFixed(3)} per case)` : ""}</span></div>`; };
  paintEst(); $("#run-headed").onchange = paintEst;
  $("#run-go").onclick = e => busy(e.currentTarget, async () => {
    const inc = $("#run-inc").value.trim().toUpperCase();
    if (inc && !/^INCTSK\d{7}$/.test(inc)) { toast("Incident numbers look like INCTSK0709519", "error"); return; }
    try { await startJob({ caseIds: list.map(c => c.caseId), incident: inc || undefined, headed: $("#run-headed").checked }); document.getElementById("modal").innerHTML = ""; }
    catch (err) { toast(err.message, "error"); }
  });
}

// ------------------------------------------------------------------ import wizard
async function importWizard(kind, meta, refresh) {
  const SUITES = meta.suites;
  const suiteSel = (id, val, sm = true) => `<select class="input${sm ? " sm" : ""}" id="${id}">${[...new Set([val, ...SUITES])].filter(Boolean).map(s => `<option ${s === val ? "selected" : ""}>${esc(s)}</option>`).join("")}<option value="__new">New suite…</option></select>`;
  const titles = { excel: ["Import from Excel or CSV", "file-spreadsheet"], ado: ["Import from Azure DevOps Test Plans", "cloud"], ai: ["Draft test cases from a requirement", "sparkles"] };
  modal(titles[kind][0], `<div class="wiz"><ol class="wiz-steps"><li class="on" data-s="1">${kind === "ai" ? "Requirement" : kind === "ado" ? "Connect and choose" : "Choose a file"}</li><li data-s="2">Review</li><li data-s="3">Done</li></ol><div class="wiz-body" id="wiz"></div></div>`);
  const W = () => $("#wiz");
  const stepTo = n => $$(".wiz-steps li").forEach(li => { li.classList.toggle("on", Number(li.dataset.s) === n); li.classList.toggle("done", Number(li.dataset.s) < n); });
  const askSuite = sel => { if (sel.value !== "__new") return; const v = prompt("Name of the new suite"); if (v && v.trim()) { const o = document.createElement("option"); o.textContent = v.trim(); sel.insertBefore(o, sel.lastElementChild); sel.value = v.trim(); } else sel.selectedIndex = 0; };

  // ---- review step shared by all sources
  const review = (rows, { origin, sourceName, draftOnly, coverage, notes, cost, onBack }) => {
    stepTo(2);
    const counts = k => rows.filter(r => r.state === k).length;
    const sel = new Set(rows.map((r, i) => (r.state === "new" || r.state === "update") ? i : -1).filter(i => i >= 0));
    W().innerHTML = `
      <div class="wiz-sum">${["new", "update", "same", "invalid"].filter(k => counts(k)).map(k => `<span class="pill ${STATE[k][0]}">${icon(STATE[k][1], 13)}${counts(k)} ${STATE[k][2].toLowerCase()}</span>`).join("")}<span class="small muted">${esc(sourceName)}</span></div>
      ${coverage && coverage.length ? `<div class="wiz-cov"><b>Acceptance criteria covered</b><ul>${coverage.map(c => `<li class="${c.covered ? "ok" : "no"}">${icon(c.covered ? "check-circle-2" : "circle-alert", 14)} ${esc(c.criterion)}</li>`).join("")}</ul>${notes ? `<p class="small muted">${esc(notes)}</p>` : ""}</div>` : ""}
      <div class="table-wrap wiz-table"><table class="tbl"><thead><tr><th class="tc-chk"><input type="checkbox" id="wz-all" aria-label="Select all"></th><th>What happens</th><th>Case</th><th>Title</th><th class="num">Steps</th><th>Priority</th></tr></thead><tbody>
        ${rows.map((r, i) => `<tr class="wz-row" data-i="${i}"><td class="tc-chk"><input type="checkbox" data-i="${i}" ${sel.has(i) ? "checked" : ""} ${r.state === "invalid" ? "disabled" : ""}></td>
          <td class="nowrap"><span class="pill ${STATE[r.state][0]}">${icon(STATE[r.state][1], 12)}${STATE[r.state][2]}</span>${r.state === "update" ? `<div class="small muted">${esc(r.diff.join(", "))}</div>` : ""}${r.state === "invalid" ? `<div class="small" style="color:var(--bad)">${esc(Object.values(r.errors).join(" "))}</div>` : ""}</td>
          <td class="mono small nowrap">${r.updateId ? esc(r.updateId) : `<span class="muted">new</span>`}${r.clientRef ? `<div class="muted">${esc(r.clientRef)}</div>` : ""}</td>
          <td><button type="button" class="linkish" data-peek="${i}">${esc(r.title || "(no title)")}</button>${r.covers && r.covers.length ? `<div class="small muted">covers: ${esc(r.covers.join("; "))}</div>` : ""}<div class="wz-peek" id="wz-peek-${i}" hidden></div></td>
          <td class="num">${r.steps.length}</td><td>${esc(r.priority || "")}</td></tr>`).join("")}</tbody></table></div>
      <div class="wiz-foot"><button class="btn" id="wz-back">${icon("arrow-left", 14)}Back</button>
        <label class="small">Save new cases as <select class="input sm" id="wz-status"><option value="Active" ${draftOnly ? "" : "selected"}>Active</option><option value="Draft" ${draftOnly ? "selected" : ""}>Draft (approve before runs)</option></select></label>
        <span class="spacer"></span>${cost ? `<span class="small muted">${cost}</span>` : ""}<button class="btn primary" id="wz-go">${icon("check", 15)}<span id="wz-go-l"></span></button></div>`;
    const label = () => { const n = sel.size; $("#wz-go-l").textContent = n ? `Import ${n} case${n === 1 ? "" : "s"}` : "Choose cases to import"; $("#wz-go").disabled = !n; $("#wz-all").checked = rows.every((r, i) => r.state === "invalid" || sel.has(i)); };
    label();
    $$(".wz-row input[type=checkbox]").forEach(cb => cb.onchange = () => { cb.checked ? sel.add(Number(cb.dataset.i)) : sel.delete(Number(cb.dataset.i)); label(); });
    $("#wz-all").onchange = e => { rows.forEach((r, i) => { if (r.state !== "invalid") e.target.checked ? sel.add(i) : sel.delete(i); }); $$(".wz-row input[type=checkbox]").forEach(cb => { cb.checked = sel.has(Number(cb.dataset.i)); }); label(); };
    $$("[data-peek]").forEach(b => b.onclick = () => { const i = Number(b.dataset.peek), r = rows[i], el = $("#wz-peek-" + i); el.hidden = !el.hidden;
      el.innerHTML = `${r.preconditions ? `<div class="small"><b>Preconditions:</b> ${esc(r.preconditions)}</div>` : ""}<ol class="dr-steps">${r.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol><div class="small"><b>Expected:</b> ${esc(r.expected)}</div>${r.externalUrl ? `<a class="small" href="${esc(r.externalUrl)}" target="_blank" rel="noopener">${icon("external-link", 12)} Open in Azure DevOps</a>` : ""}`; });
    $("#wz-back").onclick = onBack;
    $("#wz-go").onclick = e => busy(e.currentTarget, async () => {
      const chosen = rows.filter((r, i) => sel.has(i)), asStatus = $("#wz-status").value;
      const out = await api("/api/qa/catalog/import/commit", { method: "POST", body: { cases: chosen, origin, sourceName, status: asStatus } });
      stepTo(3);
      const ids = [...out.created, ...out.updated];
      W().innerHTML = `<div class="wiz-done">${icon("check-circle-2", 34)}<h3>${out.created.length} added, ${out.updated.length} updated${out.unchanged.length ? `, ${out.unchanged.length} unchanged` : ""}</h3>
        ${out.failed.length ? `<p class="small" style="color:var(--bad)">${out.failed.length} could not be imported: ${esc(out.failed.map(f => f.title).join("; "))}</p>` : ""}
        <p class="small muted">Every change is recorded in each case's history.${out.created.length && asStatus === "Draft" ? " New cases are Drafts: approve them to include them in suite runs." : ""}</p>
        <div class="row" style="justify-content:center;margin-top:14px">${ids.length ? `<button class="btn primary" id="wz-show">${icon("list", 15)}Show these cases</button><button class="btn" id="wz-run">${icon("play", 15)}Run them with AI</button>` : ""}<button class="btn" data-close>Close</button></div></div>`;
      const sh = $("#wz-show"); if (sh) sh.onclick = () => { document.getElementById("modal").innerHTML = ""; SEL = new Set(ids); const h = "#/qa/cases?ids=" + ids.join(","); if (location.hash === h) refresh(); else location.hash = h; };
      const rn = $("#wz-run"); if (rn) rn.onclick = async () => { const all = await api("/api/qa/catalog?all=1"); document.getElementById("modal").innerHTML = ""; runDialog(all.filter(c => ids.includes(c.caseId))); };
      refresh();
    });
  };

  // ---- Excel / CSV
  const excel = () => {
    stepTo(1);
    W().innerHTML = `<label class="drop" id="drop" tabindex="0">${icon("upload", 28)}<b>Drop an Excel workbook (.xlsx) or CSV here</b><span class="small muted">or click to choose a file. Both layouts work: one row per case, or one row per step like the client's TS_REGRESSION workbook.</span><input type="file" id="file" accept=".xlsx,.csv" hidden></label>
      <p class="small muted" style="margin-top:10px">Columns are found by their header: Test Case ID, Title, Priority, Steps, Expected Result, and optionally Preconditions, Area, Suite, Role. <a href="/api/qa/catalog/template.xlsx">Download the template</a>.</p><div id="sheets"></div>`;
    const drop = $("#drop"), input = $("#file");
    const take = async f => {
      if (!f) return;
      if (f.size > 8e6) { toast("The file is larger than 8 MB.", "error"); return; }
      $("#sheets").innerHTML = `<div class="ai-wait">${icon("loader", 16)} Reading ${esc(f.name)}…</div>`;
      try {
        const r = await api("/api/qa/catalog/import/parse", { method: "POST", body: { name: f.name, data: await fileB64(f) } });
        $("#sheets").innerHTML = `<h3 class="dr-h">${esc(f.name)}: choose the sheets to import</h3><div class="sheet-list">${r.sheets.map((s, i) => `<div class="sheet ${s.cases.length ? "" : "empty"}">
            <label class="sheet-pick"><input type="checkbox" data-sh="${i}" ${s.cases.length ? "checked" : "disabled"}><b>${esc(s.sheet.trim())}</b><span class="small muted">${s.cases.length} case${s.cases.length === 1 ? "" : "s"}${s.cases.length ? ` · ${s.cases.filter(c => c.state === "new").length} new, ${s.cases.filter(c => c.state === "update").length} changed, ${s.cases.filter(c => c.state === "same").length} unchanged` : ""}</span></label>
            ${s.cases.length ? `<label class="small sheet-suite">into suite ${suiteSel("sh-suite-" + i, s.suite)}</label>` : ""}
            ${Object.keys(s.columns).length ? `<div class="small muted sheet-cols">Columns: ${Object.entries(s.columns).map(([k, v]) => `<span class="colmap">${esc(v)} → ${k}</span>`).join(" ")}</div>` : ""}
            ${s.warnings.length ? `<div class="small sheet-warn">${icon("info", 13)} ${esc(s.warnings.join(" "))}</div>` : ""}</div>`).join("")}</div>
          <div class="wiz-foot"><span class="spacer"></span><button class="btn primary" id="sh-next">Review cases${icon("chevron-right", 15)}</button></div>`;
        $$("#sheets select").forEach(s => s.onchange = () => askSuite(s));
        $("#sh-next").onclick = e => busy(e.currentTarget, async () => {
          const picked = r.sheets.map((s, i) => ({ s, i })).filter(({ i }) => $(`[data-sh="${i}"]`).checked);
          const cases = picked.flatMap(({ s, i }) => s.cases.map(c => ({ ...c, suite: $("#sh-suite-" + i).value, source: `${f.name} · ${s.sheet.trim()}` })));
          const m = await api("/api/qa/catalog/import/match", { method: "POST", body: { cases } });
          review(m.cases, { origin: "Excel import", sourceName: f.name, onBack: excel });
        });
      } catch (err) { $("#sheets").innerHTML = `<div class="callout bad-callout">${icon("alert-triangle", 15)} ${esc(err.message)}</div>`; }
    };
    drop.onclick = () => input.click(); drop.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } };
    input.onchange = () => take(input.files[0]);
    drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); }; drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); take(e.dataTransfer.files[0]); };
  };

  // ---- Azure DevOps
  let conn = null;
  const adoForm = async () => {
    stepTo(1);
    const s = meta.ado || {};
    W().innerHTML = `<div class="ado">
      <div class="ado-mode seg" role="radiogroup" aria-label="Connection"><label class="seg-opt"><input type="radio" name="ado-m" value="live" ${s.hasPat ? "checked" : ""}>My Azure DevOps organization</label><label class="seg-opt"><input type="radio" name="ado-m" value="sample" ${s.hasPat ? "" : "checked"}>Sample project (no account needed)</label></div>
      <div id="ado-live" class="ado-grid">
        <div class="field"><label for="ado-org">Organization</label><div class="ado-url"><span class="muted small">dev.azure.com/</span><input class="input" id="ado-org" value="${esc(s.org || "")}" placeholder="your-org"></div></div>
        <div class="field"><label for="ado-proj">Project</label><input class="input" id="ado-proj" value="${esc(s.project || "")}" placeholder="EIM360"></div>
        <div class="field wide"><label for="ado-pat">Personal access token</label><input class="input" id="ado-pat" type="password" autocomplete="off" placeholder="${s.hasPat ? `Saved (${esc(s.patSource)}); leave empty to keep it` : "Scopes: Test Management (Read), Work Items (Read)"}">
          <span class="small muted">Held in the server's memory only, never written to disk. Or set ADO_ORG, ADO_PROJECT and ADO_PAT in .env.</span></div>
      </div>
      <p class="small muted" id="ado-sample-note" hidden>A built-in project with the same API responses as Azure Test Plans: plan "EIM 360 · Release 2.5 regression" with 3 suites and 7 test cases. Use it to show the flow without signing in to Azure DevOps.</p>
      <div class="row"><button class="btn primary" id="ado-connect">${icon("plug", 15)}Connect</button><span class="small" id="ado-msg"></span></div>
      <div id="ado-pick"></div>
      <p class="small muted ado-zephyr">${icon("info", 13)} Cases written in Azure Test Plans are Test Case work items and come through here with their steps and expected results. If the testing team writes cases in a plug-in that keeps them outside Azure DevOps (for example Zephyr), that tool's own API would be added as another source.</p></div>`;
    const mode = () => $("input[name=ado-m]:checked").value;
    const setMode = () => { $("#ado-live").hidden = mode() === "sample"; $("#ado-sample-note").hidden = mode() !== "sample"; $("#ado-pick").innerHTML = ""; $("#ado-msg").textContent = ""; };
    $$("input[name=ado-m]").forEach(r => r.onchange = setMode); setMode();
    $("#ado-connect").onclick = e => busy(e.currentTarget, async () => {
      $("#ado-msg").innerHTML = `${icon("loader", 14)} Connecting…`;
      try {
        conn = mode() === "sample" ? await api("/api/qa/ado/connect", { method: "POST", body: { sample: true } }) : await api("/api/qa/ado/connect", { method: "POST", body: { org: $("#ado-org").value.trim(), project: $("#ado-proj").value.trim(), pat: $("#ado-pat").value.trim() } });
        $("#ado-msg").innerHTML = `<span style="color:var(--ok)">${icon("check-circle-2", 14)} Connected to ${esc(conn.org)}/${esc(conn.project)}${conn.sample ? " (sample)" : ""}: ${conn.plans.length} test plan${conn.plans.length === 1 ? "" : "s"}</span>`;
        if (!conn.plans.length) { $("#ado-pick").innerHTML = `<p class="small">No test plans in this project. <button class="btn sm" id="ado-all">Pull every Test Case work item instead</button></p>`; $("#ado-all").onclick = ev => busy(ev.currentTarget, () => pull({ scope: "project" })); return; }
        $("#ado-pick").innerHTML = `<div class="ado-grid">
          <div class="field"><label for="ado-plan">Test plan</label><select class="input" id="ado-plan">${conn.plans.map(p => `<option value="${p.id}">${esc(p.name)} (#${p.id})</option>`).join("")}</select></div>
          <div class="field"><label for="ado-suite">Suite</label><select class="input" id="ado-suite"></select></div>
          <div class="field"><label for="ado-target">Put them in catalog suite</label>${suiteSel("ado-target", "Azure DevOps", false)}</div></div>
          <div class="wiz-foot"><span class="spacer"></span><button class="btn primary" id="ado-pull">${icon("download", 15)}Fetch test cases</button></div>`;
        const loadSuites = async () => { const list = await api("/api/qa/ado/suites", { method: "POST", body: { sample: conn.sample, planId: Number($("#ado-plan").value) } });
          const depth = x => { let d = 0, p = x.parent; while (p) { d++; p = (list.find(y => y.id === p) || {}).parent; } return d; };
          $("#ado-suite").innerHTML = `<option value="plan">Whole plan (all suites)</option>${list.map(x => `<option value="${x.id}">${"  ".repeat(depth(x))}${esc(x.name)}${x.count != null ? ` (${x.count})` : ""}</option>`).join("")}<option value="project">Every Test Case in the project</option>`; };
        await loadSuites(); $("#ado-plan").onchange = loadSuites;
        $("#ado-target").onchange = () => askSuite($("#ado-target"));
        $("#ado-pull").onclick = ev => busy(ev.currentTarget, () => { const v = $("#ado-suite").value; return pull({ scope: v === "plan" || v === "project" ? v : "suite", planId: Number($("#ado-plan").value), suiteId: Number(v) || null }); });
      } catch (err) { $("#ado-msg").innerHTML = `<span style="color:var(--bad)">${icon("alert-triangle", 14)} ${esc(err.message)}</span>`; }
    });
  };
  const pull = async q => {
    try {
      const r = await api("/api/qa/ado/pull", { method: "POST", body: { ...q, sample: conn.sample, suiteName: ($("#ado-target") || {}).value || "Azure DevOps" } });
      if (!r.cases.length) { toast("No test cases found there", "error"); return; }
      review(r.cases, { origin: "Azure DevOps", sourceName: `${conn.org}/${conn.project}${conn.sample ? " (sample)" : ""}`, onBack: adoForm });
    } catch (err) { toast(err.message, "error"); }
  };

  // ---- AI from a requirement
  const ai = async () => {
    stepTo(1);
    const stories = await api("/api/qa/ado/stories").catch(() => []);
    W().innerHTML = `<div class="ai-gen">
      <div class="field"><label for="ai-req">Requirement, user story or acceptance criteria</label><textarea class="input" id="ai-req" rows="8" placeholder="Paste the user story and its acceptance criteria…"></textarea>
        <div class="small muted ai-pick">Or load a user story from Azure DevOps: <input class="input sm" id="ai-wi" placeholder="work item id" style="width:130px"> <button class="btn sm" id="ai-load">${icon("cloud", 13)}Load</button>
          ${stories.length ? `<span>Sample stories: ${stories.map(s => `<button class="chip" data-story="${s.id}" title="${esc(s.title)}">#${s.id} ${esc(s.title.slice(0, 38))}${s.title.length > 38 ? "…" : ""}</button>`).join(" ")}</span>` : ""}</div></div>
      <div class="ado-grid"><div class="field"><label for="ai-suite">Into catalog suite</label>${suiteSel("ai-suite", "Regression", false)}</div><div class="field"><label for="ai-max">At most</label><select class="input" id="ai-max">${[3, 4, 5, 6, 8].map(n => `<option ${n === 5 ? "selected" : ""}>${n}</option>`).join("")}</select></div></div>
      <p class="small muted">Gemini reads the requirement and the EIM 360 application guide, then drafts cases for the main flow, validation and the database effect. Drafts are saved as Draft until a person approves them.</p>
      <div class="wiz-foot"><span class="spacer"></span><button class="btn primary" id="ai-go">${icon("sparkles", 15)}Draft test cases</button></div><div id="ai-out"></div></div>`;
    let ref = "";
    $("#ai-suite").onchange = () => askSuite($("#ai-suite"));
    const load = async (id, sample) => { try { const s = await api("/api/qa/ado/story", { method: "POST", body: { id, sample } }); $("#ai-req").value = s.text; ref = `${s.type || "Work item"} ${s.id}${s.sample ? " (sample)" : ""}: ${s.title}${s.url ? " " + s.url : ""}`; toast(`Loaded ${s.type || "work item"} ${s.id}`); } catch (err) { toast(err.message, "error"); } };
    $$("[data-story]").forEach(b => b.onclick = () => load(Number(b.dataset.story), true));
    $("#ai-load").onclick = () => { const id = Number($("#ai-wi").value); if (!id) { toast("Enter a work item id", "error"); return; } load(id, !(meta.ado && meta.ado.hasPat)); };
    $("#ai-go").onclick = e => busy(e.currentTarget, async () => {
      $("#ai-out").innerHTML = `<div class="ai-wait">${icon("loader", 16)} Gemini is drafting test cases from the requirement…</div>`;
      try {
        const r = await api("/api/qa/catalog/ai-generate", { method: "POST", body: { requirement: $("#ai-req").value, suite: $("#ai-suite").value, max: Number($("#ai-max").value), requirementRef: ref || "Pasted requirement" } });
        const req = $("#ai-req").value;
        review(r.cases.map(c => ({ ...c, origin: "AI from requirement" })), { origin: "AI from requirement", sourceName: ref || "pasted requirement", draftOnly: true, coverage: r.coverage, notes: r.notes,
          cost: `${esc(r.model || "")} · $${(r.costUsd || 0).toFixed(4)} · ${((r.latencyMs || 0) / 1000).toFixed(1)} s`, onBack: () => { ai().then(() => { $("#ai-req").value = req; }); } });
      } catch (err) { $("#ai-out").innerHTML = `<div class="callout bad-callout">${icon("alert-triangle", 15)} ${esc(err.message)}</div>`; }
    });
  };

  ({ excel, ado: adoForm, ai })[kind]();
}
