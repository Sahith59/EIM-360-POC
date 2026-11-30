// AI vs manual testing: cost and time dashboard.
// Every AI figure starts from a measured AI-driven run (tokens, cost and time per case); the scenario controls
// scale it to more cases, a different cadence or model. Manual time is a planning estimate until stopwatch
// timings are recorded on the Manual Timing page.
import { icon } from "../icons.js";
import { api, esc, fmtDate, download, $, $$ } from "../core.js";

const FREQ = [["monthly", "Every release (monthly)", 12], ["weekly", "Weekly", 52], ["twice", "Twice a week", 104], ["daily", "Every working day", 260]];
const C_MAN = "#c0661c", C_AI = "#1d5fa8", C_AI_SOFT = "#9dbbe0";
const FTE_HOURS = 1690; // 6.5 productive hours x 260 working days
const CI_PER_MIN = 0.006; // GitHub Actions Linux runner, USD per minute

const money = (v, d) => { if (v == null || !isFinite(v)) return "n/a"; const a = Math.abs(v); const dp = d ?? (a < 1 ? 2 : a < 100 ? 2 : 0); return (v < 0 ? "-$" : "$") + a.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }); };
const money0 = v => money(v, Math.abs(v) < 10 ? 2 : 0);
const hrs = h => { if (h == null || !isFinite(h)) return "n/a"; const m = Math.round(h * 60); if (m < 60) return `${m} min`; const H = Math.floor(m / 60), M = m % 60; return M ? `${H} h ${M} min` : `${H} h`; };
const tok = n => n >= 1e9 ? (n / 1e9).toFixed(2) + " B" : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + " M" : n >= 1e3 ? Math.round(n / 1e3) + " K" : String(Math.round(n));
const pct = v => Math.round(v * 100) + "%";
const niceMax = v => { const p = 10 ** Math.floor(Math.log10(v || 1)); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
// axis ticks on round numbers: a nice step, then as many steps as the data needs
const ticks = vmax => { const step = niceMax(vmax / 4); const top = Math.ceil(vmax / step) * step; const out = []; for (let v = 0; v <= top + 1e-9; v += step) out.push(v); return { top, out }; };
const kfmt = v => v >= 1e6 ? "$" + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + "M" : v >= 1e3 ? "$" + (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + "k" : "$" + Math.round(v);

// ---------------------------------------------------------------- the model (plain arithmetic, all inputs visible)
function perCaseBasis(run) {
  const P = run.perCase, n = P.length || 1, sum = k => P.reduce((a, c) => a + c[k], 0);
  return { input: sum("input") / n, cached: sum("cached") / n, output: sum("output") / n, wallSec: (run.durationMs / 1000) / n, workers: run.workers || 4 };
}
const tokenCost = (b, m, conservative) => conservative ? (b.input * m.input + b.output * m.output) / 1e6 * 1.5 : ((b.input - b.cached) * m.input + b.cached * m.cached + b.output * m.output) / 1e6;

function compute(S, D, n = S.n) {
  const b = perCaseBasis(D.run), m = D.models.find(x => x.id === S.model) || D.models[0];
  const cycles = FREQ.find(f => f[0] === S.freq)[2];
  const cons = S.pricing === "conservative";
  // manual
  const report = n <= 30 ? n / 30 : 1 + (n - 30) / 90;
  const manH = n * S.manMin / 60 + report;
  const manCycle = manH * S.rate;
  // AI
  const perCaseLow = tokenCost(b, m, false), perCaseHigh = tokenCost(b, m, true);
  const tokCycle = n * (cons ? perCaseHigh : perCaseLow);
  const runMin = n * b.wallSec * (b.workers / S.workers) / 60 * (cons ? 1.5 : 1);
  const reviewH = Math.max(0.5, n / 150);
  const ciCycle = runMin * CI_PER_MIN;
  const aiCycle = tokCycle + reviewH * S.rate + ciCycle;
  const upkeepYear = Math.max(2, n / 40) * 12 * S.engRate;
  const setup = S.setupH * S.engRate + n * (8 / 60) * S.rate + 3 * n * perCaseHigh / 1.5;
  const manYear = manCycle * cycles, aiYear = aiCycle * cycles + upkeepYear;
  const tokensPerRun = n * (b.input + b.output);
  const breakEven = manYear / 12 - aiYear / 12 > 0 ? setup / (manYear / 12 - aiYear / 12) : null;
  return { n, b, m, cycles, cons, manH, manCycle, perCaseLow, perCaseHigh, tokCycle, tokCycleLow: n * perCaseLow, tokCycleHigh: n * perCaseHigh, runMin, reviewH, ciCycle, aiCycle, aiH: runMin / 60 + reviewH,
    upkeepYear, setup, manYear, aiYear, saveYear: manYear - aiYear, saveCycle: manCycle - aiCycle, tokensPerRun, tokensYear: tokensPerRun * cycles, tokYear: tokCycle * cycles,
    tokYearLow: n * perCaseLow * cycles, tokYearHigh: n * perCaseHigh * cycles, fte: manH * cycles / FTE_HOURS, breakEven, manDays: manH / 6.5 };
}

// ---------------------------------------------------------------- view
export async function value(view, q) {
  const params = new URLSearchParams((q || "").replace(/^\?/, ""));
  const D = await api("/api/qa/value" + (params.get("run") ? "?run=" + encodeURIComponent(params.get("run")) : ""));
  if (!D.run) { view.innerHTML = `<div class="card"><div class="card-body empty-state">${icon("bar-chart-3", 28)}<h2>No AI-driven run yet</h2><p class="muted">Run the AI agent once (Test Case Catalog, select cases, Run with AI) and this page fills in from the measured tokens, cost and time.</p></div></div>`; return; }
  const num = (k, d, lo, hi) => { const v = Number(params.get(k)); return isFinite(v) && v >= lo && v <= hi && params.get(k) !== null ? v : d; };
  const S = {
    n: num("n", D.run.cases, 5, 2000), freq: FREQ.some(f => f[0] === params.get("f")) ? params.get("f") : "weekly",
    model: D.models.some(m => m.id === params.get("model")) ? params.get("model") : D.models[0].id, pricing: params.get("pricing") === "conservative" ? "conservative" : "measured",
    manMin: num("min", 10, 1, 120), rate: num("rate", 25, 5, 300), engRate: num("eng", 35, 5, 300), workers: num("w", D.run.workers || 4, 1, 16), setupH: num("setup", 16, 0, 400),
  };
  const run = D.run;
  view.innerHTML = `
  <div class="page-head vd-head"><div><h1>AI vs manual testing: cost and time</h1>
    <p>Built from <a href="#/qa/runs/${esc(run.id)}"><b>${esc(run.id)}</b></a>, where Gemini drove Chrome through ${run.cases} test cases on ${fmtDate(run.startedAt)}. Change the scenario below and every figure recalculates from that run.</p></div>
    <div class="row vd-tools">
      ${D.candidates.length > 1 ? `<label class="small muted" for="vd-run">Measured run</label><select class="input sm" id="vd-run" style="width:auto">${D.candidates.map(c => `<option value="${esc(c.id)}" ${c.id === run.id ? "selected" : ""}>${esc(c.id)} (${c.cases} cases)</option>`).join("")}</select>` : ""}
      <button class="btn" id="vd-csv">${icon("download", 15)}Projection (CSV)</button><button class="btn" id="vd-print">${icon("printer", 15)}Print</button></div></div>

  <section class="vd-scenario card" aria-label="Scenario">
    <div class="vd-field vd-n"><label for="vd-n">Test cases in the regression</label>
      <div class="vd-nrow"><input type="range" id="vd-n" min="5" max="1000" step="5" value="${Math.min(1000, S.n)}" aria-describedby="vd-n-help"><input class="input vd-ninput" id="vd-n-num" type="number" min="5" max="2000" value="${S.n}" aria-label="Number of test cases"></div>
      <div class="vd-presets" id="vd-n-help">${[[30, "Today: 30 Incident Mgmt"], [100, "100"], [250, "250"], [500, "500: all of EIM 360"], [1000, "1,000: with ETL jobs"]].map(([v, t]) => `<button class="chip" data-n="${v}">${t}</button>`).join("")}</div></div>
    <div class="vd-choices"><div class="vd-field"><label>How often it runs</label><div class="seg vd-seg" role="radiogroup" aria-label="Run frequency">${FREQ.map(([k, t]) => `<label class="seg-opt"><input type="radio" name="vd-f" value="${k}" ${S.freq === k ? "checked" : ""}>${t}</label>`).join("")}</div></div>
    <div class="vd-field"><label>AI model</label><div class="seg vd-seg" role="radiogroup" aria-label="AI model">${D.models.map(m => `<label class="seg-opt" title="${esc(m.note)}"><input type="radio" name="vd-model" value="${m.id}" ${S.model === m.id ? "checked" : ""}>${esc(m.name)}${m.measured ? "" : " <span class='muted small'>(projected)</span>"}</label>`).join("")}</div></div>
    <div class="vd-field"><label>Token pricing</label><div class="seg vd-seg" role="radiogroup" aria-label="Token pricing">
      <label class="seg-opt" title="What the run actually cost: Gemini's prompt cache bills repeated context at 10%"><input type="radio" name="vd-p" value="measured" ${S.pricing === "measured" ? "checked" : ""}>As measured</label>
      <label class="seg-opt" title="Business-case basis: no cache discount and a 50% allowance on tokens and run time"><input type="radio" name="vd-p" value="conservative" ${S.pricing === "conservative" ? "checked" : ""}>Conservative</label></div></div></div>
    <details class="vd-more"><summary>${icon("settings", 14)}Rates and assumptions</summary>
      <div class="vd-more-grid">
        <div class="field"><label for="vd-min">Manual minutes per case</label><input class="input" id="vd-min" type="number" min="1" max="120" step="0.5" value="${S.manMin}">
          <span class="small muted">${D.manual.count ? `Your stopwatch average: <a href="#" id="vd-use-sw">${(D.manual.avgSec / 60).toFixed(1)} min</a> (${D.manual.count} timing${D.manual.count === 1 ? "" : "s"})` : `Planning estimate. <a href="#/qa/timing">Time a case by hand</a> to replace it.`}</span></div>
        <div class="field"><label for="vd-rate">Tester rate ($ per hour)</label><input class="input" id="vd-rate" type="number" min="5" max="300" value="${S.rate}"><span class="small muted">$25 offshore (business case). US loaded: $72.70.</span></div>
        <div class="field"><label for="vd-eng">Automation engineer ($ per hour)</label><input class="input" id="vd-eng" type="number" min="5" max="300" value="${S.engRate}"><span class="small muted">Set-up and upkeep of the app guide and test data.</span></div>
        <div class="field"><label for="vd-w">Browsers in parallel</label><input class="input" id="vd-w" type="number" min="1" max="16" value="${S.workers}"><span class="small muted">The measured run used ${run.workers}.</span></div>
        <div class="field"><label for="vd-setup">Set-up hours (engineer)</label><input class="input" id="vd-setup" type="number" min="0" max="400" value="${S.setupH}"><span class="small muted">Environment, logins, app guide. Plus a person reviewing the first run.</span></div>
      </div></details>
  </section>

  <section class="card vd-hero" id="vd-hero" aria-live="polite"></section>
  <div class="grid g4 vd-kpis" id="vd-kpis"></div>

  <div class="grid g2 vd-charts">
    <div class="card"><div class="card-head"><h2>${icon("line-chart", 17)}Cost per year as the suite grows</h2><span class="small muted" id="vd-c1-sub"></span></div><div class="card-body"><div id="vd-c1" class="vd-chart"></div></div></div>
    <div class="card"><div class="card-head"><h2>${icon("bar-chart-3", 17)}First year, month by month</h2><span class="small muted" id="vd-c2-sub"></span></div><div class="card-body"><div id="vd-c2" class="vd-chart"></div></div></div>
  </div>

  <div class="card vd-proj"><div class="card-head"><h2>${icon("receipt", 17)}Tokens and cost as the number of test cases grows</h2><span class="small muted" id="vd-proj-sub"></span></div><div class="table-wrap" id="vd-proj"></div>
    <p class="small muted vd-note" id="vd-proj-note"></p></div>

  <div class="grid g2">
    <div class="card"><div class="card-head"><h2>${icon("flask-conical", 17)}What one case actually cost</h2><a class="small" href="#/qa/runs/${esc(run.id)}">Open the run</a></div><div class="card-body" id="vd-evidence"></div></div>
    <div class="card"><div class="card-head"><h2>${icon("bot", 17)}Gemini 3.5 Flash vs 2.5 Flash</h2></div><div class="card-body" id="vd-models"></div></div>
  </div>

  <details class="card vd-assume" open><summary class="card-head"><h2>${icon("info", 17)}How every number is worked out</h2></summary><div class="card-body" id="vd-assume"></div></details>`;

  const tip = document.createElement("div"); tip.className = "vd-tip"; tip.setAttribute("role", "tooltip"); document.body.appendChild(tip);
  const obs = new MutationObserver(() => { if (!view.contains($("#vd-hero"))) { tip.remove(); obs.disconnect(); } });
  obs.observe(view, { childList: true });

  const render = () => {
    const R = compute(S, D);
    const qs = new URLSearchParams({ n: S.n, f: S.freq, model: S.model, pricing: S.pricing, min: S.manMin, rate: S.rate, eng: S.engRate, w: S.workers, setup: S.setupH, ...(params.get("run") ? { run: params.get("run") } : {}) });
    history.replaceState(null, "", "#/qa/value?" + qs.toString());
    hero(R); kpis(R); chartGrowth(R); chartYear(R); projection(R); evidence(R); models(R); assumptions(R);
  };

  // ---- hero: one regression cycle, both lanes on the same time scale
  const hero = R => {
    const max = Math.max(R.manH, R.aiH), w = h => Math.max(0.6, h / max * 100);
    const runW = w(R.runMin / 60), revW = w(R.reviewH);
    const save = R.saveCycle / R.manCycle, timeSave = 1 - R.aiH / R.manH;
    $("#vd-hero").innerHTML = `
      <div class="vd-hero-head"><h2>One regression cycle: ${R.n.toLocaleString()} test cases</h2>
        <p class="vd-hero-line">${R.saveCycle > 0 ? `The AI run plus a person's review takes <b>${hrs(R.aiH)}</b> instead of <b>${hrs(R.manH)}</b>, and costs <b>${money0(R.aiCycle)}</b> instead of <b>${money0(R.manCycle)}</b>.` : `At these settings the AI cycle costs more than manual testing.`}</p></div>
      <div class="vd-lanes" role="img" aria-label="Manual ${hrs(R.manH)} and ${money0(R.manCycle)}; AI ${hrs(R.aiH)} and ${money0(R.aiCycle)} per cycle">
        <div class="vd-lane"><div class="vd-who"><span class="vd-sw" style="background:${C_MAN}"></span>Manual tester</div>
          <div class="vd-track"><div class="vd-bar" style="width:${w(R.manH)}%;background:${C_MAN}"></div></div>
          <div class="vd-fig"><b>${hrs(R.manH)}</b><span>${R.manDays >= 0.75 ? `≈ ${Math.max(1, R.manDays).toFixed(R.manDays < 1.5 ? 0 : 1)} working day${R.manDays < 1.5 ? "" : "s"}` : "same day"}</span></div><div class="vd-fig"><b>${money0(R.manCycle)}</b><span>tester time</span></div></div>
        <div class="vd-lane"><div class="vd-who"><span class="vd-sw" style="background:${C_AI}"></span>AI + Playwright</div>
          <div class="vd-track"><div class="vd-bar" style="width:${runW}%;background:${C_AI}" title="AI run: ${hrs(R.runMin / 60)}"></div><div class="vd-bar vd-bar-rev" style="width:${revW}%" title="Review by a person: ${hrs(R.reviewH)}"></div>
            <span class="vd-seg-lbl">${hrs(R.runMin / 60)} unattended run, then ${hrs(R.reviewH)} review by a person</span></div>
          <div class="vd-fig"><b>${hrs(R.aiH)}</b><span>${R.aiH <= 6.5 ? "same day" : `≈ ${(R.aiH / 6.5).toFixed(1)} days`}</span></div><div class="vd-fig"><b>${money0(R.aiCycle)}</b><span>${money(R.tokCycle)} AI tokens + review</span></div></div>
      </div>
      <div class="vd-save">${R.saveCycle > 0 ? `${icon("check-circle-2", 18)}<span>Every cycle saves <b>${hrs(R.manH - R.aiH)}</b> of elapsed time (${pct(timeSave)} faster) and <b>${money0(R.saveCycle)}</b> (${pct(save)} lower cost).</span>` : `${icon("alert-triangle", 18)}<span>Check the rates: the AI cycle is not cheaper at these settings.</span>`}</div>`;
  };

  const kpis = R => {
    const f = FREQ.find(x => x[0] === S.freq);
    $("#vd-kpis").innerHTML = [
      ["Manual testing per year", money0(R.manYear), `${R.cycles} cycles, ${Math.round(R.manH * R.cycles).toLocaleString()} tester hours (${R.fte.toFixed(1)} FTE)`, C_MAN],
      ["AI + Playwright per year", money0(R.aiYear), `tokens ${money0(R.tokYear)}, review ${money0(R.reviewH * S.rate * R.cycles)}, upkeep ${money0(R.upkeepYear)}`, C_AI],
      ["Saved per year", R.saveYear > 0 ? money0(R.saveYear) : "none", R.saveYear > 0 ? `${pct(R.saveYear / R.manYear)} lower; set-up ${money0(R.setup)} pays back in ${R.breakEven < 1 ? "under a month" : R.breakEven.toFixed(1) + " months"}` : "AI costs more at these settings", null],
      ["AI tokens per year", tok(R.tokensYear), `${tok(R.tokensPerRun)} per run · ${money0(R.tokYearLow)} to ${money0(R.tokYearHigh)} a year`, null],
    ].map(([l, v, foot, c]) => `<div class="card kpi"><div class="label">${c ? `<span class="vd-sw" style="background:${c}"></span>` : ""}${l}</div><div class="value">${v}</div><div class="foot">${foot}</div></div>`).join("") + `<p class="small muted vd-kpi-note">${esc(f[1])}, ${R.n.toLocaleString()} cases, ${esc(R.m.name)}, ${S.pricing === "measured" ? "token cost as measured. The business case deck uses the Conservative setting (no cache discount, 50% allowance)" : "conservative token cost and run time, the basis of the business case deck"}.</p>`;
  };

  // ---- chart helpers (SVG, one y axis, hover tooltip)
  const svgW = 560, svgH = 260, pad = { l: 54, r: 16, t: 14, b: 34 };
  const showTip = (ev, html) => { tip.innerHTML = html; tip.style.display = "block"; const r = tip.getBoundingClientRect(); let x = ev.clientX + 14, y = ev.clientY + 14; if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - 14; if (y + r.height > innerHeight - 8) y = ev.clientY - r.height - 14; tip.style.left = x + "px"; tip.style.top = y + "px"; };
  const hideTip = () => { tip.style.display = "none"; };

  const chartGrowth = R0 => {
    const xs = [], X1 = Math.max(1000, Math.ceil(S.n / 100) * 100);
    for (let n = 10; n <= X1; n += X1 / 60) xs.push(Math.round(n));
    const pts = xs.map(n => { const r = compute(S, D, n); const lo = compute({ ...S, pricing: "measured" }, D, n), hi = compute({ ...S, pricing: "conservative" }, D, n); return { n, man: r.manYear, ai: r.aiYear, lo: Math.min(lo.aiYear, hi.aiYear), hi: Math.max(lo.aiYear, hi.aiYear) }; });
    const T = ticks(Math.max(...pts.map(p => Math.max(p.man, p.hi)))), ymax = T.top;
    const W = svgW - pad.l - pad.r, H = svgH - pad.t - pad.b;
    const sx = n => pad.l + (n - 0) / X1 * W, sy = v => pad.t + H - v / ymax * H;
    const line = k => pts.map((p, i) => `${i ? "L" : "M"}${sx(p.n).toFixed(1)},${sy(p[k]).toFixed(1)}`).join("");
    const band = pts.map((p, i) => `${i ? "L" : "M"}${sx(p.n).toFixed(1)},${sy(p.hi).toFixed(1)}`).join("") + pts.slice().reverse().map(p => `L${sx(p.n).toFixed(1)},${sy(p.lo).toFixed(1)}`).join("") + "Z";
    const yt = T.out, xt = [0, .2, .4, .6, .8, 1].map(f => Math.round(f * X1));
    const cur = compute(S, D, S.n);
    // direct labels at the current number of cases, kept at least 16 px apart
    let yM = sy(cur.manYear) - 8, yA = sy(cur.aiYear) + 16;
    if (yA - yM < 16) { yM = Math.min(yM, yA - 16); }
    yA = Math.min(yA, pad.t + H - 4); yM = Math.min(yM, yA - 16);
    const lx = sx(S.n) > svgW - 170 ? sx(S.n) - 8 : sx(S.n) + 8, anchor = sx(S.n) > svgW - 170 ? "end" : "start";
    $("#vd-c1-sub").textContent = `${FREQ.find(f => f[0] === S.freq)[1].toLowerCase()} runs`;
    $("#vd-c1").innerHTML = `<svg viewBox="0 0 ${svgW} ${svgH}" class="vd-svg" role="img" aria-label="Annual cost of manual testing and AI testing from 10 to ${X1} test cases">
      ${yt.map(v => `<line x1="${pad.l}" x2="${svgW - pad.r}" y1="${sy(v)}" y2="${sy(v)}" class="vd-grid"/><text x="${pad.l - 8}" y="${sy(v) + 4}" text-anchor="end" class="vd-ax">${kfmt(v)}</text>`).join("")}
      ${xt.map(n => `<text x="${sx(n)}" y="${svgH - 12}" text-anchor="middle" class="vd-ax">${n.toLocaleString()}</text>`).join("")}
      <text x="${svgW - pad.r}" y="${svgH - 0}" text-anchor="end" class="vd-ax">test cases</text>
      <path d="${band}" fill="${C_AI}" opacity=".13"/>
      <path d="${line("man")}" fill="none" stroke="${C_MAN}" stroke-width="2"/>
      <path d="${line("ai")}" fill="none" stroke="${C_AI}" stroke-width="2"/>
      <line x1="${sx(S.n)}" x2="${sx(S.n)}" y1="${pad.t}" y2="${pad.t + H}" class="vd-now"/>
      <circle cx="${sx(S.n)}" cy="${sy(cur.manYear)}" r="5" fill="${C_MAN}" stroke="#fff" stroke-width="2"/><circle cx="${sx(S.n)}" cy="${sy(cur.aiYear)}" r="5" fill="${C_AI}" stroke="#fff" stroke-width="2"/>
      <text x="${lx}" y="${yM}" text-anchor="${anchor}" class="vd-dl">Manual ${kfmt(cur.manYear)}</text>
      <text x="${lx}" y="${yA}" text-anchor="${anchor}" class="vd-dl">AI ${kfmt(cur.aiYear)}</text>
      <line class="vd-cross" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + H}" style="display:none"/>
      <rect x="${pad.l}" y="${pad.t}" width="${W}" height="${H}" fill="transparent" class="vd-hit"/></svg>
      <div class="vd-legend"><span><i style="background:${C_MAN}"></i>Manual testing</span><span><i style="background:${C_AI}"></i>AI + Playwright</span><span><i style="background:${C_AI};opacity:.25"></i>AI range: as measured to conservative</span><span class="muted">Click the chart to set the number of cases</span></div>`;
    const svg = $("#vd-c1 svg"), hit = svg.querySelector(".vd-hit"), cross = svg.querySelector(".vd-cross");
    const at = ev => { const r = svg.getBoundingClientRect(); const x = (ev.clientX - r.left) / r.width * svgW; return Math.max(10, Math.min(X1, Math.round(((x - pad.l) / W * X1) / 5) * 5)); };
    hit.onmousemove = ev => { const n = at(ev), r = compute(S, D, n); cross.style.display = ""; cross.setAttribute("x1", sx(n)); cross.setAttribute("x2", sx(n));
      showTip(ev, `<b>${n.toLocaleString()} test cases</b><div><i style="background:${C_MAN}"></i>Manual ${money0(r.manYear)} / yr</div><div><i style="background:${C_AI}"></i>AI ${money0(r.aiYear)} / yr</div><div class="muted">Saves ${money0(r.saveYear)} (${pct(r.saveYear / r.manYear)})</div>`); };
    hit.onmouseleave = () => { cross.style.display = "none"; hideTip(); };
    hit.onclick = ev => { S.n = at(ev); syncN(); render(); };
  };

  const chartYear = R => {
    const months = [...Array(13).keys()];
    const man = months.map(m => R.manYear / 12 * m), ai = months.map(m => R.setup + R.aiYear / 12 * m);
    const T = ticks(Math.max(...man, ...ai)), ymax = T.top;
    const W = svgW - pad.l - pad.r, H = svgH - pad.t - pad.b, bw = W / 13 / 2 - 3;
    const sx = m => pad.l + m * (W / 13) + 4, sy = v => pad.t + H - v / ymax * H;
    const yt = T.out;
    $("#vd-c2-sub").textContent = R.breakEven != null && R.breakEven <= 12 ? `break-even in month ${Math.max(1, Math.ceil(R.breakEven))}` : "cumulative cost incl. set-up";
    $("#vd-c2").innerHTML = `<svg viewBox="0 0 ${svgW} ${svgH}" class="vd-svg" role="img" aria-label="Cumulative cost over the first 12 months">
      ${yt.map(v => `<line x1="${pad.l}" x2="${svgW - pad.r}" y1="${sy(v)}" y2="${sy(v)}" class="vd-grid"/><text x="${pad.l - 8}" y="${sy(v) + 4}" text-anchor="end" class="vd-ax">${kfmt(v)}</text>`).join("")}
      ${months.map(m => `<g class="vd-mo" data-m="${m}">
        <path d="${barPath(sx(m), sy(man[m]), bw, pad.t + H - sy(man[m]))}" fill="${C_MAN}"/>
        <path d="${barPath(sx(m) + bw + 2, sy(ai[m]), bw, pad.t + H - sy(ai[m]))}" fill="${C_AI}"/>
        <text x="${sx(m) + bw + 1}" y="${svgH - 12}" text-anchor="middle" class="vd-ax">${m === 0 ? "Start" : "M" + m}</text>
        <rect x="${sx(m) - 3}" y="${pad.t}" width="${W / 13}" height="${H}" fill="transparent"/></g>`).join("")}
      <line x1="${pad.l}" x2="${svgW - pad.r}" y1="${pad.t + H}" y2="${pad.t + H}" class="vd-base"/></svg>
      <div class="vd-legend"><span><i style="background:${C_MAN}"></i>Manual, cumulative</span><span><i style="background:${C_AI}"></i>AI incl. ${money0(R.setup)} set-up, cumulative</span></div>`;
    $$("#vd-c2 .vd-mo").forEach(g => { const m = Number(g.dataset.m);
      g.onmousemove = ev => showTip(ev, `<b>${m === 0 ? "Start (set-up)" : "End of month " + m}</b><div><i style="background:${C_MAN}"></i>Manual ${money0(man[m])}</div><div><i style="background:${C_AI}"></i>AI ${money0(ai[m])}</div><div class="muted">${man[m] >= ai[m] ? "Saved so far " + money0(man[m] - ai[m]) : "Still paying back " + money0(ai[m] - man[m])}</div>`);
      g.onmouseleave = hideTip; });
  };
  const barPath = (x, y, w, h) => { if (h <= 0.5) return ""; const r = Math.min(4, w / 2, h); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; };

  const projection = R => {
    const ns = [...new Set([30, 100, 250, 500, 1000, S.n])].sort((a, b) => a - b);
    const rows = ns.map(n => compute(S, D, n));
    const f = FREQ.find(x => x[0] === S.freq);
    $("#vd-proj-sub").textContent = `${f[1]} · ${R.m.name}`;
    $("#vd-proj").innerHTML = `<table class="tbl vd-ptable" data-testid="projection-table"><thead><tr>
      <th class="num">Test cases</th><th class="num">Tokens per run</th><th class="num">AI tokens per run</th><th class="num">AI tokens per month</th><th class="num">AI tokens per year</th>
      <th class="num">AI run time</th><th class="num">Manual time per run</th><th class="num">Manual per year</th><th class="num">AI per year (all-in)</th><th class="num">Saved per year</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.n === S.n ? "vd-cur" : ""}" data-n="${r.n}" tabindex="0"><td class="num"><b>${r.n.toLocaleString()}</b>${r.n === 30 ? ' <span class="muted small">measured</span>' : r.n === 500 ? ' <span class="muted small">EIM 360</span>' : ""}</td>
        <td class="num">${tok(r.tokensPerRun)}</td><td class="num">${money(r.tokCycle)}<div class="vd-range">${r.cons ? `measured ${money(r.tokCycleLow)}` : `up to ${money(r.tokCycleHigh)}`}</div></td>
        <td class="num">${money0(r.tokYear / 12)}</td><td class="num">${money0(r.tokYear)}<div class="vd-range">${r.cons ? `measured ${money0(r.tokYearLow)}` : `up to ${money0(r.tokYearHigh)}`}</div></td>
        <td class="num">${hrs(r.runMin / 60)}</td><td class="num">${hrs(r.manH)}</td><td class="num">${money0(r.manYear)}</td><td class="num">${money0(r.aiYear)}</td>
        <td class="num"><b>${r.saveYear > 0 ? money0(r.saveYear) : "none"}</b><div class="vd-range">${r.saveYear > 0 ? pct(r.saveYear / r.manYear) + " lower" : ""}</div></td></tr>`).join("")}</tbody></table>`;
    $("#vd-proj-note").innerHTML = `Token cost scales with the measured average of <b>${tok(R.b.input + R.b.output)} tokens per case</b> (${tok(R.b.input)} in, ${tok(R.b.output)} out; ${pct(R.b.cached / R.b.input)} of input served from Gemini's prompt cache). The range runs from the cost as measured to the conservative basis (no cache discount, 50% allowance). "All-in" adds a person's review of every run and upkeep of the app guide and test data. Click a row to use it above.`;
    $$("#vd-proj tr[data-n]").forEach(tr => { const go = () => { S.n = Number(tr.dataset.n); syncN(); render(); }; tr.onclick = go; tr.onkeydown = e => { if (e.key === "Enter") go(); }; });
  };

  const evidence = R => {
    const P = run.perCase.slice().sort((a, b) => a.costUsd - b.costUsd);
    const max = niceMax(Math.max(...P.map(p => p.costUsd))), W = 520, H = 96, l = 12, r = 12;
    const sx = v => l + v / max * (W - l - r);
    const med = P[Math.floor(P.length / 2)], p90 = P[Math.floor(P.length * 0.9)] || P[P.length - 1];
    const pass = P.filter(p => p.status === "passed"), fail = P.filter(p => p.status !== "passed");
    const avg = a => a.length ? a.reduce((s, p) => s + p.costUsd, 0) / a.length : 0;
    const avgT = a => a.length ? a.reduce((s, p) => s + p.wallMs, 0) / a.length / 1000 : 0;
    // simple beeswarm: stack dots that would overlap
    const placed = [];
    const dots = P.map(p => { const x = sx(p.costUsd); let y = 0; while (placed.some(q => Math.abs(q.x - x) < 9 && q.y === y)) y++; placed.push({ x, y }); return { p, x, y }; });
    $("#vd-evidence").innerHTML = `
      <div class="vd-ev-stats"><div><b>${money(run.costUsd / run.cases, 3)}</b><span>average AI cost per case</span></div><div><b>${money(avg(pass), 3)}</b><span>per passing case (${pass.length}), ${avgT(pass).toFixed(0)} s</span></div><div><b>${money(avg(fail), 3)}</b><span>per failing case (${fail.length}), ${avgT(fail).toFixed(0)} s, incl. root cause</span></div></div>
      <svg viewBox="0 0 ${W} ${H + 26}" class="vd-svg" role="img" aria-label="AI cost of each of the ${P.length} cases">
        <line x1="${l}" x2="${W - r}" y1="${H}" y2="${H}" class="vd-base"/>
        ${[0, .25, .5, .75, 1].map(f => `<text x="${sx(f * max)}" y="${H + 18}" text-anchor="middle" class="vd-ax">${money(f * max, 2)}</text>`).join("")}
        ${dots.map(d => `<circle cx="${d.x}" cy="${H - 8 - d.y * 10}" r="4.5" fill="${d.p.status === "passed" ? "var(--ok)" : "var(--bad)"}" stroke="#fff" stroke-width="1.5" class="vd-dot" data-i="${P.indexOf(d.p)}"/>`).join("")}
      </svg>
      <div class="vd-legend"><span><i style="background:var(--ok)"></i>Passed</span><span><i style="background:var(--bad)"></i>Failed (product defect found)</span><span class="muted">Median ${money(med.costUsd, 3)}, 90th percentile ${money(p90.costUsd, 3)}. Hover a dot for the case.</span></div>`;
    $$("#vd-evidence .vd-dot").forEach(c => { const p = P[Number(c.dataset.i)];
      c.onmousemove = ev => showTip(ev, `<b>${esc(p.caseId)}</b> ${p.status === "passed" ? "passed" : "failed"}<div class="muted" style="max-width:260px">${esc(p.title)}</div><div>${money(p.costUsd, 4)} · ${(p.wallMs / 1000).toFixed(1)} s · ${p.calls} AI decisions</div><div class="muted">${tok(p.input)} in (${pct(p.cached / (p.input || 1))} cached), ${tok(p.output)} out</div>`);
      c.onmouseleave = hideTip; c.onclick = () => { location.hash = `#/qa/runs/${run.id}/${p.idx}/trace`; }; });
  };

  const models = R => {
    const rows = D.models.map(m => { const r = compute({ ...S, model: m.id }, D); return { m, r }; });
    const max = Math.max(...rows.map(x => x.r.tokYear));
    $("#vd-models").innerHTML = `<p class="small muted" style="margin:0 0 12px">AI token cost for ${S.n.toLocaleString()} cases, ${FREQ.find(f => f[0] === S.freq)[1].toLowerCase()}. Same measured token counts, each model's list price.</p>
      ${rows.map(({ m, r }) => `<div class="vd-mrow ${m.id === S.model ? "on" : ""}"><div class="vd-mname">${esc(m.name)}${m.measured ? ' <span class="pill ok" style="font-size:11px">measured</span>' : ' <span class="pill" style="font-size:11px">projected</span>'}</div>
        <div class="vd-mbar"><i style="width:${Math.max(1, r.tokYear / max * 100)}%;background:${m.measured ? C_AI : C_AI_SOFT}"></i></div>
        <div class="vd-mval"><b>${money0(r.tokYear)}</b> a year<span>${money(r.tokCycle)} per run · $${m.input} / $${m.output} per 1M in / out</span></div></div>`).join("")}
      <p class="small muted" style="margin:12px 0 0">${esc(D.models.find(m => !m.measured).note)}</p>`;
  };

  const assumptions = R => {
    const f = FREQ.find(x => x[0] === S.freq);
    const li = (h, t) => `<li><b>${h}</b> ${t}</li>`;
    $("#vd-assume").innerHTML = `<div class="grid g2 vd-assume-grid">
      <div><h3>Manual testing</h3><ul>
        ${li("Time per cycle", `= cases × ${S.manMin} min + reporting (1 h for 30 cases, plus 1 h per extra 90 cases). For ${R.n.toLocaleString()} cases: ${hrs(R.manH)}.`)}
        ${li("Cost per cycle", `= hours × $${S.rate} per hour = ${money0(R.manCycle)}.`)}
        ${li("Per year", `= ${R.cycles} cycles (${f[1].toLowerCase()}) = ${money0(R.manYear)}. FTE = hours ÷ ${FTE_HOURS} productive hours a year.`)}
        ${li("Source", D.manual.count ? `${D.manual.count} stopwatch timing(s) recorded, average ${(D.manual.avgSec / 60).toFixed(1)} min per case (before the write-up). The 10 minutes per case default is a planning estimate.` : "10 minutes per case is a planning estimate, to be replaced by stopwatch timings from the testers.")}
      </ul></div>
      <div><h3>AI + Playwright</h3><ul>
        ${li("Tokens per case", `measured on ${esc(run.id)}: ${tok(R.b.input)} input (${tok(R.b.cached)} from cache) and ${tok(R.b.output)} output on average over ${run.cases} cases.`)}
        ${li("Token price", `${esc(R.m.name)}: $${R.m.input} input, $${R.m.cached} cached input, $${R.m.output} output per 1M tokens. ${S.pricing === "conservative" ? "Conservative: no cache discount, × 1.5." : "As measured: cached input at 10%."}`)}
        ${li("Run time", `measured ${(R.b.wallSec).toFixed(1)} s per case with ${R.b.workers} browsers in parallel, scaled to ${S.workers} browsers${S.pricing === "conservative" ? ", × 1.5" : ""}: ${hrs(R.runMin / 60)} for ${R.n.toLocaleString()} cases. Unattended.`)}
        ${li("Review by a person", `max(30 min, cases ÷ 150 h) at $${S.rate} per hour: ${hrs(R.reviewH)} per cycle. A QA lead approves every failure before a defect is raised.`)}
        ${li("Upkeep", `max(2, cases ÷ 40) hours a month at $${S.engRate}: ${money0(R.upkeepYear)} a year (app guide, test data). CI runner $${CI_PER_MIN} per minute: ${money(R.ciCycle)} per run.`)}
        ${li("Set-up", `${S.setupH} h engineer + a person reviewing the first run (8 min per case) + 3 calibration runs: ${money0(R.setup)}.`)}
      </ul></div></div>
      <p class="small muted" style="margin:12px 0 0">Not included: AI tool seats and the retained manual testing used in the business case deck, which shows the full picture for 300 cases. Prices: Gemini API list prices (standard tier). Runs counted as ${f[1].toLowerCase()} = ${R.cycles} a year.</p>`;
  };

  // ---- inputs
  const syncN = () => { $("#vd-n").value = Math.min(1000, S.n); $("#vd-n-num").value = S.n; $$(".chip[data-n]").forEach(c => c.classList.toggle("on", Number(c.dataset.n) === S.n)); };
  let raf = 0; const soon = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); };
  $("#vd-n").oninput = e => { S.n = Number(e.target.value); syncN(); soon(); };
  $("#vd-n-num").onchange = e => { const v = Math.round(Number(e.target.value)); if (v >= 5 && v <= 2000) { S.n = v; syncN(); render(); } else e.target.value = S.n; };
  $$(".chip[data-n]").forEach(c => c.onclick = () => { S.n = Number(c.dataset.n); syncN(); render(); });
  $$("input[name=vd-f]").forEach(r => r.onchange = () => { S.freq = r.value; render(); });
  $$("input[name=vd-model]").forEach(r => r.onchange = () => { S.model = r.value; render(); });
  $$("input[name=vd-p]").forEach(r => r.onchange = () => { S.pricing = r.value; render(); });
  [["vd-min", "manMin"], ["vd-rate", "rate"], ["vd-eng", "engRate"], ["vd-w", "workers"], ["vd-setup", "setupH"]].forEach(([id, k]) => { $("#" + id).oninput = e => { const v = Number(e.target.value); if (isFinite(v) && v >= Number(e.target.min) && v <= Number(e.target.max)) { S[k] = v; soon(); } }; });
  const sw = $("#vd-use-sw"); if (sw) sw.onclick = e => { e.preventDefault(); S.manMin = Math.round(D.manual.avgSec / 6) / 10; $("#vd-min").value = S.manMin; render(); };
  const rs = $("#vd-run"); if (rs) rs.onchange = () => { location.hash = `#/qa/value?run=${encodeURIComponent(rs.value)}`; };
  $("#vd-print").onclick = () => window.print();
  $("#vd-csv").onclick = () => {
    const ns = [...new Set([10, 30, 50, 100, 250, 500, 750, 1000, S.n])].sort((a, b) => a - b);
    const head = ["Test cases", "Runs per year", "Model", "Token pricing", "Tokens per run", "AI token cost per run (USD)", "AI token cost per month", "AI token cost per year", "AI token cost per year (as measured)", "AI token cost per year (conservative)", "AI run time per cycle (min)", "Review per cycle (h)", "AI all-in per year", "Manual hours per cycle", "Manual cost per year", "Saved per year", "Manual FTE"];
    const rows = ns.map(n => { const r = compute(S, D, n); return [n, r.cycles, r.m.name, S.pricing, Math.round(r.tokensPerRun), r.tokCycle.toFixed(2), (r.tokYear / 12).toFixed(2), r.tokYear.toFixed(2), r.tokYearLow.toFixed(2), r.tokYearHigh.toFixed(2), r.runMin.toFixed(1), r.reviewH.toFixed(2), r.aiYear.toFixed(0), r.manH.toFixed(1), r.manYear.toFixed(0), r.saveYear.toFixed(0), r.fte.toFixed(2)]; });
    const q = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
    download(`EIM360_AI_vs_manual_projection_${S.freq}.csv`, "﻿" + [head, ...rows].map(r => r.map(q).join(",")).join("\r\n") + `\r\n\r\nBasis: ${run.id} (${run.cases} cases, ${run.model}), manual ${S.manMin} min per case at $${S.rate}/h\r\n`, "text/csv");
  };
  syncN();
  render();
}
