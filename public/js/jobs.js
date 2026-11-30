// AI run started from the app: a small progress panel that stays on screen across pages until the run finishes.
import { icon } from "./icons.js";
import { api, esc, fmtDur, toast } from "./core.js";

let timer = null, started = 0;

function panel() {
  let el = document.getElementById("job");
  if (!el) { el = document.createElement("div"); el.id = "job"; el.className = "job"; el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite"); document.body.appendChild(el); }
  return el;
}

function paint(s) {
  const el = panel();
  if (s.state === "idle") { el.remove(); return; }
  const done = s.done.length, pct = Math.round(done / s.total * 100);
  const running = s.state === "running";
  const el2 = (Date.now() - new Date(s.startedAt).getTime());
  el.innerHTML = `<div class="job-head">${running ? `<span class="job-spin">${icon("loader", 16)}</span>` : icon(s.failed ? "circle-alert" : "check-circle-2", 16)}
      <b>${running ? "AI run in progress" : s.state === "failed" && !done ? "The AI run could not start" : "AI run finished"}</b><span class="spacer"></span>${running ? "" : `<button class="icon-btn" id="job-x" aria-label="Close">${icon("x", 16)}</button>`}</div>
    <div class="job-sub"><span class="mono">${esc(s.runId)}</span> · ${done} of ${s.total} case${s.total === 1 ? "" : "s"}${s.headed ? " · browser visible" : ""} · ${fmtDur(running ? el2 : new Date(s.finishedAt) - new Date(s.startedAt))}</div>
    <div class="job-bar"><i class="p" style="width:${s.total ? s.passed / s.total * 100 : 0}%"></i><i class="f" style="width:${s.total ? s.failed / s.total * 100 : 0}%"></i></div>
    <div class="job-counts"><span>${icon("check-circle-2", 13)} ${s.passed} passed</span><span>${icon("x-circle", 13)} ${s.failed} failed</span>${running ? `<span class="muted">${s.total - done} to go</span>` : ""}</div>
    ${s.done.length ? `<ul class="job-list">${s.done.slice(-4).map(d => `<li class="${d.status}">${icon(d.status === "passed" ? "check" : "x", 12)}<span class="mono">${esc(d.caseId)}</span> ${esc(d.title)} <span class="muted">${esc(d.took)}</span></li>`).join("")}</ul>` : running ? `<div class="small muted">Gemini is reading the cases and opening the app…</div>` : ""}
    ${!running && s.state === "failed" && !done ? `<pre class="job-log">${esc((s.tail || []).join("\n") || s.error || "")}</pre>` : ""}
    ${!running && done ? `<div class="row" style="margin-top:8px"><a class="btn sm primary" href="#/qa/runs/${esc(s.runId)}">${icon("list", 14)}Open the run</a><a class="btn sm" href="#/qa/value">${icon("scale", 14)}Cost dashboard</a></div>` : ""}`;
  const x = document.getElementById("job-x"); if (x) x.onclick = () => { el.remove(); sessionStorage.setItem("eim.jobSeen", s.runId); };
}

async function poll() {
  clearTimeout(timer);
  let s;
  try { s = await api("/api/qa/agent-jobs/current"); } catch { timer = setTimeout(poll, 4000); return; }
  if (s.state === "idle" || (s.state !== "running" && sessionStorage.getItem("eim.jobSeen") === s.runId)) { const el = document.getElementById("job"); if (el) el.remove(); return; }
  paint(s);
  if (s.state === "running") timer = setTimeout(poll, 2000);
  else if (started) { started = 0; toast(`AI run finished: ${s.passed} passed, ${s.failed} failed`); }
}

export async function startJob(body) {
  const s = await api("/api/qa/agent-jobs", { method: "POST", body });
  started = Date.now(); sessionStorage.removeItem("eim.jobSeen");
  toast(`AI run started: ${s.total} case${s.total === 1 ? "" : "s"}`);
  paint(s); timer = setTimeout(poll, 1500);
  return s;
}

export function resumeJobs() { poll(); }
