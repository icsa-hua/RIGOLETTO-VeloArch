/**
 * Results › Details: one design's block diagram with everything the engine says about it, the sensitivity of the
 * ranking and the trust behind the numbers. Part of the shared results views (results_view.js).
 *
 * Exports
 *   DiagramTab{d, uc, scenario, sel, go}     point chooser, diagram (+ Download SVG), partner IP, operating points,
 *                                            power by budget line, workloads, non-AI functions, unused components
 *   Sensitivity{d, rerunHref}
 *   Trust{d, uc, scenario, sel, go}
 *   PartnerIPs{p}                            the partner IP of a design and how it connects
 *   PointChooser{d, uc, scenario, id, onPick, label}
 *   jobLabel(job, d)
 */
import { html, useMemo, useState } from "../../lib/preact.js";
import { fmtBytes, fmtInt, fmtNum, fmtPct, fmtTime, isNum } from "../../lib/format.js";
import { Chart } from "../../lib/charts.js";
import { PointName, ProvBadge, SOURCES, SOURCE_LABEL, TrustChip, plain, pointName } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  Details,
  Dialog,
  EmptyState,
  ErrorPanel,
  Field,
  Icon,
  InfoTip,
  KeyValue,
  Loading,
  Section,
  Select,
  Stat,
  Table,
  cx,
  icon,
} from "../../lib/components.js";
import {
  PointDiagram,
  Verdict,
  cached,
  fmtMetric,
  gatingLabel,
  humanize,
  metricLabel,
  opLabel,
  patternLabel,
  readable,
  tierLabel,
  usePage,
  usePoints,
  dimsText,
  fnLabel,
  paramLabel,
  usePartnerWords,
  useWorkloadNames,
} from "./results_common.js";
import { air, useApi } from "../../lib/api.js";

const enc = encodeURIComponent;
const cardHref = (id) => `#/library/cards/${enc(id)}`;

export const jobLabel = (job, d, wl) => (d && d.job_names && d.job_names[job]) || (wl && wl[job]) || readable(job);

// ------------------------------------------------------------------------------------------------ chooser
export function PointChooser({ d, uc, scenario, id, onPick, label = "Design" }) {
  const page = usePage(uc, { table: "stored", limit: 400, brief: 1 }, scenario);
  const list = (page.data && page.data.rows) || [];
  const options = useMemo(() => {
    const opts = list.map((p) => ({ value: p.id, label: `${fmtInt(p.rank)}. ${pointName(p, p.id)}${p.feasible ? "" : " (violates a requirement)"}` }));
    if (id && !list.some((p) => p.id === id)) opts.unshift({ value: id, label: pointName(d.names && d.names[id], id) });
    return opts;
  }, [list, id]);
  return html`<${Field} label=${html`${label}<${InfoTip} text="The best-ranked designs. Others open from All designs." />`}>
    <${Select} value=${id} onChange=${onPick} options=${options} placeholder=${page.loading ? "Loading the designs…" : "Choose a design"} disabled=${page.loading && !list.length} />
  </${Field}>`;
}

function PointHeader({ p, d, wl }) {
  const violations = p.violations || [];
  const tier = tierLabel(p.tier, usePartnerWords());
  return html`<div class="xr-point-head">
    <div class="xr-point-titles">
      <div class="xr-eyebrow">Rank ${isNum(p.rank) ? fmtInt(p.rank) : "–"}${tier ? ` · ${tier}` : ""}</div>
      <h2 class="xr-point-title" data-tip=${p.id}>${p.name || p.id}</h2>
      ${p.variant ? html`<div class="xr-hero-variant">${p.variant}</div>` : null}
    </div>
    <div class="xr-hero-tags">
      <${Verdict} ok=${p.feasible} okText="Meets every requirement" badText=${`${fmtInt(violations.length)} ${violations.length === 1 ? "violation" : "violations"}`} />
      <${Badge} variant="outline">${patternLabel(p.pattern)}</${Badge}>
      ${p.trust ? html`<${TrustChip} trust=${p.trust} />` : null}
    </div>
    ${violations.length
      ? html`<${Details} summary="Violated requirements" meta=${`${violations.length}`}>
          <ul class="xr-why">${violations.map((v, i) => html`<li key=${i}>${readable(v, d.names, wl)}</li>`)}</ul>
        </${Details}>`
      : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ sections
/** "layers: wl_a 5, wl_b 5" → "Layers of A (5), B (5)"; "realises: wl_x/item" → "Realises X: item". */
function roleText(role, wl) {
  const s = String(role || "");
  const m = /^(\w+):\s*(.*)$/.exec(s);
  if (!m) return readable(s, null, wl);
  const kind = m[1].toLowerCase();
  const rest = m[2];
  if (kind === "layers") {
    const items = rest.split(/,\s*/).map((x) => {
      const mm = /^(\S+)\s+(\d+)$/.exec(x.trim());
      return mm ? `${(wl && wl[mm[1]]) || readable(mm[1])} (${mm[2]} layers)` : readable(x, null, wl);
    });
    return `Runs ${items.join(", ")}`;
  }
  if (kind === "realises") return `Realises ${rest.split(/,\s*/).map((f) => fnLabel(f, wl)).join(", ")}`;
  return humanize(readable(s, null, wl));
}

export function PartnerIPs({ p, wl, bare }) {
  const partnerWords = usePartnerWords();
  const rows = p.partner_ips || [];
  // without partner IP in the explorations the only IP listed here is the visitor's own: shown only when used
  if (!partnerWords && !rows.length && !bare) return null;
  const columns = [
    {
      key: "ip",
      label: "IP",
      render: (r) => html`<div class="stack gap-2">
        <a href=${cardHref(r.card)} data-tip=${r.card}>${r.name || r.card}</a>
        ${r.partner ? html`<span class="small muted">${r.partner}</span>` : null}
      </div>`,
    },
    { key: "role", label: "Role in this design", render: (r) => html`<span class="xr-wrap">${roleText(r.role, wl) || "–"}</span>` },
    {
      key: "attach",
      label: "Connects to",
      render: (r) => html`<div class="stack gap-2"><span>${humanize(r.attach) || "–"}</span><span class="small muted">${patternLabel(r.pattern)}</span></div>`,
    },
    {
      key: "interfaces",
      label: "Interfaces",
      render: (r) => html`<div class="stack gap-2">
        <span>${(r.interfaces || []).map((x) => String(x).toUpperCase()).join(", ") || "–"}</span>
        ${r.interfaces_source && r.interfaces_source !== "document" ? html`<span class="small muted">${humanize(r.interfaces_source)}</span>` : null}
      </div>`,
    },
    {
      key: "domain",
      label: "Domain",
      render: (r) =>
        r.domain
          ? html`<span class="row gap-6">${r.domain}${r.domain_note ? html`<span data-tip=${readable(r.domain_note)}><${Icon} name="triangle-alert" size=${14} /></span>` : null}</span>`
          : null,
    },
    { key: "fpga", label: "FPGA clock", align: "right", render: (r) => (isNum(r.fpga_clock_mhz) ? `${fmtNum(r.fpga_clock_mhz, 3)} MHz` : html`<span class="muted">Not stated</span>`) },
  ];
  const host = p.host_candidates;
  const cited = host ? [...(host.cited || []), ...(host.candidates || [])] : [];
  const body = html`<${Table} columns=${columns} rows=${rows} rowKey="instance_id" empty=${partnerWords ? "This design uses no partner IP." : "None."} ariaLabel=${partnerWords ? "Partner IP of the design" : "Your IP in the design"} class="xr-wide" />
    ${host || (p.platform_notes || []).length
      ? html`<div class="xr-notes">
          ${host
            ? html`<p>
                Host core: <a href=${cardHref(host.host)}>${host.host}</a> (generic).
                ${cited.length ? ` Core IP described for other use cases: ${cited.map((r) => readable(r.label)).join(", ")}.` : ""}
              </p>`
            : null}
          ${(p.platform_notes || []).map((n, i) => html`<p key=${i}>${readable(n)}.</p>`)}
        </div>`
      : null}`;
  if (bare) return body;
  return html`<${Details} summary=${partnerWords ? "Partner IP" : "Your IP"} meta=${rows.length ? `${rows.length}` : "None"}>${body}</${Details}>`;
}

function OperatingPoints({ p }) {
  const o = p.operating_points;
  if (!o || !o.core) return null;
  const rows = [
    { id: "core", domain: "Core domain", x: o.core, units: o.core.host ? `Host ${o.core.host}` : "" },
    ...(o.ai || []).map((a) => ({ id: a.instance_id, domain: `AI engines (${humanize(a.domain)})`, x: a, units: `${a.instance_id}: ${a.card}` })),
  ];
  const columns = [
    { key: "domain", label: "Domain", className: "cell-strong" },
    { key: "point", label: "Operating point", render: (r) => html`${opLabel(r.x.point)}${r.x.is_nominal ? html` <span class="muted">(nominal)</span>` : null}` },
    { key: "vf", label: "Voltage / frequency", align: "right", render: (r) => (isNum(r.x.voltage_v) ? `${fmtNum(r.x.voltage_v, 3)} V · ${fmtNum(r.x.frequency_ghz, 3)} GHz` : null) },
    { key: "clock", label: "Clock", align: "right", render: (r) => (isNum(r.x.clock_mhz) ? `${fmtNum(r.x.clock_mhz, 4)} MHz` : null) },
    { key: "gating", label: "Clock gating", render: (r) => gatingLabel(r.x.gating) },
    { key: "units", label: "Units", muted: true, render: (r) => r.units },
  ];
  return html`<${Card} title="Operating points" padded=${false}>
    <${Table} dense columns=${columns} rows=${rows} rowKey="id" ariaLabel="Operating points" class="xr-flush xr-wide" />
    ${!(o.ai || []).length ? html`<p class="small muted xr-card-note">No AI engine outside the core: the AI domain has no operating point.</p>` : null}
  </${Card}>`;
}

function PowerBreakdown({ p, d, wl }) {
  const lines = p.budget_lines || [];
  if (!lines.length) return null;
  const units = d.metric_units || {};
  const sum = (k) => lines.reduce((a, l) => a + (isNum(l[k]) ? l[k] : 0), 0);
  const w = (k) => (r) => fmtMetric("power_mw", r[k], units);
  const rows = [...lines.map((l, i) => ({ ...l, i })), { i: "total", total: true, group: "", item: "Total", area_mm2: sum("area_mm2"), leakage_mw: sum("leakage_mw"), work_mw: sum("work_mw"), clock_mw: sum("clock_mw"), power_mw: sum("power_mw") }];
  const columns = [
    { key: "group", label: "Group", render: (r) => (r.total ? html`<span></span>` : humanize(readable(r.group))) },
    { key: "item", label: "Budget line", render: (r) => html`<span class=${cx("xr-wrap", r.total && "strong")} data-tip=${r.note ? readable(r.note, null, wl) : null}>${r.total ? "Total" : readable(String(r.item || "").replace(/^[^\s:]*\.[^\s:]*:\s+/, ""), null, wl)}</span>` },
    { key: "area", label: "Area", align: "right", render: (r) => fmtMetric("area_mm2", r.area_mm2, units) },
    { key: "leak", label: "Leakage", align: "right", render: w("leakage_mw") },
    { key: "work", label: "Dynamic", align: "right", render: w("work_mw") },
    { key: "clock", label: "Idle clock", align: "right", render: w("clock_mw") },
    { key: "power", label: "Power", align: "right", render: (r) => html`<span class=${cx("num", r.total && "strong")}>${fmtMetric("power_mw", r.power_mw, units)}</span>` },
  ];
  return html`<${Card} title=${html`Power and area by budget line<${InfoTip} text="Leakage, dynamic power of the work done, and idle clock power." />`} padded=${false}>
    <${Table} dense columns=${columns} rows=${rows} rowKey="i" rowClass=${(r) => (r.total ? "xr-total" : null)} ariaLabel="Power and area by budget line" class="xr-flush xr-wide" />
  </${Card}>`;
}

function engineName(p, id) {
  const e = [...(p.engines || []), ...(p.nonai || [])].find((x) => x.instance_id === id);
  return e ? e.name || e.card : readable(id);
}

export function jobUtilisation(job) {
  const list = (job && job.assignment) || [];
  const t = list.reduce((a, l) => a + (isNum(l.time_us) ? l.time_us : 0), 0);
  if (!t) return null;
  return list.reduce((a, l) => a + (isNum(l.time_us) && isNum(l.utilisation) ? l.time_us * l.utilisation : 0), 0) / t;
}

function Jobs({ p, d, highlight, wl }) {
  const jobs = p.jobs || [];
  if (!jobs.length) return null;
  const columns = [
    {
      key: "job",
      label: "Workload",
      render: (j) => html`<div class="row row-wrap gap-6">
        <span class="cell-strong">${jobLabel(j.job, d, wl)}</span>
        ${highlight && j.workload === highlight ? html`<${Badge} size="sm" variant="solid">Your model</${Badge}>` : null}
      </div>`,
    },
    { key: "role", label: "Role", render: (j) => humanize(j.role) },
    { key: "rate", label: "Rate", align: "right", render: (j) => (isNum(j.rate) ? `${fmtNum(j.rate, 3)}/s` : null) },
    {
      key: "latency",
      label: "Latency",
      align: "right",
      render: (j) =>
        isNum(j.latency_ms)
          ? fmtTime(j.latency_ms / 1000)
          : html`<span class="status status-warning" data-tip=${(j.reasons || []).map((r) => readable(r)).join("\n") || null}><${Icon} name="circle-x" size=${14} />Not met</span>`,
    },
    { key: "util", label: "Utilisation", align: "right", render: (j) => (isNum(jobUtilisation(j)) ? fmtPct(jobUtilisation(j), 0) : null) },
    { key: "bottleneck", label: "Bottleneck", render: (j) => (j.bottleneck ? engineName(p, j.bottleneck) : null) },
    {
      key: "traffic",
      label: "Traffic per run",
      align: "right",
      title: "Bytes moved per invocation: system interconnect and DRAM",
      render: (j) => (j.traffic_bytes ? html`<span class="num">${fmtBytes(j.traffic_bytes.system)}</span><span class="muted small"> · DRAM ${fmtBytes(j.traffic_bytes.dram)}</span>` : null),
    },
    {
      key: "layers",
      label: "Layers",
      render: (j) => {
        const list = j.assignment || [];
        if (!list.length) return null;
        const engines = [...new Set(list.map((a) => engineName(p, a.engine)))];
        return html`<details class="xr-layers">
          <summary>${fmtInt(list.length)} on ${engines.join(", ")}</summary>
          <table class="xr-mini">
            <tbody>${list.map((a, i) => html`<tr key=${i}><td>${readable(a.layer)}</td><td>${engineName(p, a.engine)}</td><td class="num">${isNum(a.time_us) ? fmtTime(a.time_us / 1e6) : ""}</td><td class="num">${isNum(a.utilisation) ? fmtPct(a.utilisation, 0) : ""}</td></tr>`)}</tbody>
          </table>
        </details>`;
      },
    },
  ];
  return html`<${Details} summary="Workloads on this design" meta=${`${jobs.length}`}>
    <${Table} columns=${columns} rows=${jobs} rowKey="job" rowClass=${(j) => (highlight && j.workload === highlight ? "is-selected" : null)} ariaLabel="Workloads on this design" class="xr-wide" />
  </${Details}>`;
}

function Functions({ p, wl }) {
  const fns = p.functions || [];
  const gaps = new Map((p.portfolio_gaps || []).filter((g) => !g.uncarded).map((g) => [g.demand_id, g]));
  if (!fns.length) return null;
  const columns = [
    { key: "function", label: "Function", render: (f) => html`<span class="cell-strong" data-tip=${f.function}>${fnLabel(f.function, wl)}</span>` },
    { key: "category", label: "Category", render: (f) => humanize(f.category) },
    { key: "realisation", label: "Realised as", render: (f) => humanize(f.realisation) },
    {
      key: "by",
      label: "By",
      render: (f) => (f.instance_id ? engineName(p, f.instance_id) : f.realisation === "software" ? "Host core (software)" : null),
    },
    {
      key: "gap",
      label: "",
      render: (f) => (gaps.has(f.function) ? html`<span data-tip=${readable(gaps.get(f.function).reason, null, wl)}><${Badge} size="sm" variant="outline">Portfolio gap</${Badge}></span>` : html`<span></span>`),
    },
  ];
  return html`<${Details} summary="Non-AI functions" meta=${`${fns.length}`}>
    <${Table} dense columns=${columns} rows=${fns} rowKey="function" ariaLabel="Non-AI functions" class="xr-wide" />
  </${Details}>`;
}

export function PointDetail({ p, d, highlight, compact, scenario }) {
  const wl = useWorkloadNames(scenario);
  return html`<div class="stack gap-16">
    ${p.matches_stored_run === false
      ? html`<${Callout}
          kind="warning"
          title=${html`Current data differs from the stored exploration<${InfoTip} text="The diagram and tables show the current data. Run the exploration again to update the ranking." />`}
        />`
      : null}
    <${Card}><${PointDiagram} svg=${p.svg} narrow=${p.svg_narrow} title=${p.name || "Block diagram"} filename=${`${p.uc || "design"}_${p.rank || "design"}.svg`} /></${Card}>
    ${compact
      ? null
      : html`<div class="xr-disclosures">
          <${PartnerIPs} p=${p} wl=${wl} />
          <${Details} summary="Operating points and power">
            <div class="stack gap-16"><${OperatingPoints} p=${p} /><${PowerBreakdown} p=${p} d=${d} wl=${wl} /></div>
          </${Details}>
          <${Jobs} p=${p} d=${d} highlight=${highlight} wl=${wl} />
          <${Functions} p=${p} wl=${wl} />
          ${(p.unused || []).length
            ? html`<${Details} summary="Unused components" meta=${`${p.unused.length}`}>
                <p class="small">${(p.unused || []).map((u) => readable(String(u))).join(", ")}</p>
              </${Details}>`
            : null}
        </div>`}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ diagram tab
export function DiagramTab({ d, uc, scenario, sel, go, highlight }) {
  const wl = useWorkloadNames(scenario);
  const id = sel[0] || ((d.recommendations || [])[0] || {}).point_id || ((d.top || [])[0] || {}).id;
  const s = usePoints(uc, id ? [id] : [], scenario);
  const p = s.data[0];
  const pick = (next) => go("diagram", [next, ...sel.filter((x) => x !== next && x !== id)].slice(0, 3));
  return html`<div class="stack gap-16">
    <div class="xr-chooser"><${PointChooser} d=${d} uc=${uc} scenario=${scenario} id=${id} onPick=${pick} /></div>
    ${s.loading && !p
      ? html`<${Loading} label="Evaluating the design…" minHeight=${320} />`
      : s.error
        ? html`<${ErrorPanel} title="The design could not be evaluated" error=${s.error} onRetry=${s.reload} />`
        : p
          ? html`<div class="stack gap-16"><${PointHeader} p=${p} d=${d} wl=${wl} /><${PointDetail} p=${p} d=${d} highlight=${highlight} scenario=${scenario} /></div>`
          : html`<${EmptyState} icon="network" title="No design to show" />`}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ sensitivity
export function Sensitivity({ d, rerunHref }) {
  const s = d.sensitivity;
  const cands = (s && s.candidates) || [];
  const N = (id) => (d.names && d.names[id]) || [id, ""];
  const same = new Set(cands.map((c) => N(c.point_id)[0])).size === 1;
  // candidates often share their name and most of their variant: the chart names only what differs
  const tokens = cands.map((c) => String(N(c.point_id)[1] || "").split(" · ").filter(Boolean));
  const common = tokens.length ? tokens[0].filter((t) => tokens.every((list) => list.includes(t))) : [];
  const axisName = (id) => {
    if (!same) return pointName(N(id), id);
    const i = cands.findIndex((c) => c.point_id === id);
    const own = (tokens[i] || []).filter((t) => !common.includes(t));
    return own.length ? own.join(" · ") : common.length ? "Nominal settings" : `Candidate ${i + 1}`;
  };
  const option = useMemo(
    () => ({
      grid: { left: 4, right: 24, top: 8, bottom: 4 },
      xAxis: { type: "value", min: 0, max: 1, axisLabel: { formatter: (v) => fmtPct(v, 0) }, valueFormatter: (v) => fmtPct(v, 0) },
      yAxis: { type: "category", data: cands.map((c) => axisName(c.point_id)).reverse(), axisLabel: { width: 260, overflow: "truncate" } },
      tooltip: { trigger: "axis", valueFormatter: (v) => fmtPct(v, 0) },
      series: [
        { name: "Ranks first", type: "bar", data: cands.map((c) => c.p_first).reverse() },
        { name: "Meets every requirement", type: "bar", data: cands.map((c) => c.p_feasible).reverse() },
      ],
    }),
    [s],
  );
  if (!s) {
    return html`<${EmptyState}
      icon="sliders-horizontal"
      title="No sensitivity analysis"
      description="Run again with samples above 0."
      action=${rerunHref ? html`<${Button} icon="refresh-cw" href=${rerunHref}>Run again</${Button}>` : null}
    />`;
  }
  const top = (d.top || [])[0];
  const table = {
    columns: [
      { key: "c", label: "Candidate", render: (c) => html`<${PointName} n=${N(c.point_id)} id=${c.point_id} />` },
      { key: "first", label: "Ranks first", align: "right", render: (c) => fmtPct(c.p_first, 0) },
      { key: "mean", label: "Mean rank", align: "right", render: (c) => fmtNum(c.mean_rank, 3) },
      { key: "feasible", label: "Meets every requirement", align: "right", render: (c) => fmtPct(c.p_feasible, 0) },
    ],
    rows: cands,
    rowKey: "point_id",
  };
  const flipCols = [
    { key: "parameter", label: "Uncertain value", render: (f) => html`<span class="xr-wrap cell-strong" data-tip=${f.parameter}>${paramLabel(f.parameter)}</span>` },
    {
      key: "end",
      label: "Moved to",
      nowrap: true,
      render: (f) => html`<span class="row gap-4"><${Icon} name=${f.end === "low" ? icon("arrow-down") : icon("arrow-up")} size=${14} />${f.end === "low" ? "Low end" : "High end"}</span>`,
    },
    { key: "factor", label: "Factor", align: "right", render: (f) => (isNum(f.factor) ? `×${fmtNum(f.factor, 3)}` : null) },
    { key: "winner", label: "New winner", render: (f) => html`<${PointName} n=${N(f.winner_after)} id=${f.winner_after} />` },
    { key: "ref", label: "Source of the value", render: (f) => html`<span class="small xr-wrap">${readable(f.ref)}</span>` },
  ];
  const ivRows = top ? Object.entries(top.intervals || {}).map(([k, iv]) => ({ k, nominal: top.metrics[k], lo: iv[0], hi: iv[1] })) : [];
  const units = d.metric_units || {};
  return html`<div class="stack gap-24">
    <div class="stat-grid">
      <${Stat} label="Samples" value=${fmtInt(s.samples)} hint=${`Seed ${s.seed}`} />
      <${Stat} label="Uncertain values" value=${fmtInt(s.n_parameters)} title="Varied together in every sample" />
      <${Stat}
        label="Ranking"
        value=${s.stable === null || s.stable === undefined ? "Not assessed" : s.stable ? "Stable" : "Not stable"}
        title=${s.stable === null || s.stable === undefined ? "Only one candidate competes with rank 1." : s.stable ? "Rank 1 stays first in most samples." : "Other candidates often rank first."}
      />
    </div>
    <${Card} title=${html`How often each candidate wins<${InfoTip} text="Share of the samples in which it ranks first, and in which it meets every requirement." />`}>
      ${same ? html`<p class="small muted mb-12">All ${N(cands[0].point_id)[0]}<${InfoTip} text=${`Every candidate is ${N(cands[0].point_id)[0]}${common.length ? ` with ${common.join(", ")}` : ""}; the chart names what differs.`} /></p>` : null}
      <${Chart} option=${option} height=${Math.max(180, 64 + 52 * cands.length)} table=${table} ariaLabel="Share of samples in which each candidate ranks first and meets every requirement" />
    </${Card}>
    <div class="xr-disclosures">
      <${Details} summary="Values that change the winner" meta=${`${(s.flips || []).length}`}>
        <${Table} columns=${flipCols} rows=${s.flips || []} rowKey=${(f, i) => `${f.parameter}-${f.end}-${i}`} empty="No single value changes the winner." ariaLabel="Values that change the winner" class="xr-wide" />
      </${Details}>
    ${ivRows.length
      ? html`<${Details} summary="Ranges of the recommended design">
          <${Table}
            dense
            columns=${[
              { key: "k", label: "Metric", render: (r) => metricLabel(r.k) },
              { key: "nominal", label: "Nominal", align: "right", render: (r) => fmtMetric(r.k, r.nominal, units) },
              { key: "lo", label: "Low", align: "right", render: (r) => fmtMetric(r.k, r.lo, units) },
              { key: "hi", label: "High", align: "right", render: (r) => fmtMetric(r.k, r.hi, units) },
            ]}
            rows=${ivRows}
            rowKey="k"
            ariaLabel="Ranges of the recommended design"
          />
        </${Details}>`
      : null}
      ${s.method ? html`<${Details} summary="Method"><p class="small">${readable(s.method)}</p></${Details}>` : null}
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ trust
function shortText(entry, id) {
  const t = (readable((entry && entry.text) || "") || "").replace(/[`*]/g, "");
  if (!t) return "A recorded assumption";
  const m = t.search(/[:(;]|\.(?=\s|$)/);
  const s = (m > 0 ? t.slice(0, m) : t).trim();
  return s.length > 60 ? `${s.slice(0, 58).trimEnd()}…` : s || id;
}

const WEAK_SHOWN = 20;

function useAssumptions() {
  return useApi(() => cached("assumptions", () => air.get("/api/assumptions"), 600000), ["assumptions"]);
}

export function Trust({ d, uc, scenario, sel, go }) {
  const id = sel[0] || ((d.recommendations || [])[0] || {}).point_id || ((d.top || [])[0] || {}).id;
  const s = usePoints(uc, id ? [id] : [], scenario);
  const reg = useAssumptions();
  const [open, setOpen] = useState(null);
  const [allWeak, setAllWeak] = useState(false);
  const R = reg.data || {};
  const p = s.data[0];
  const weakest = (p && p.weakest) || [];
  const pick = (next) => go("trust", [next, ...sel.filter((x) => x !== next && x !== id)].slice(0, 3));
  const assumptions = p ? Object.entries(p.assumption_ids || {}).sort((a, b) => b[1] - a[1]) : [];
  const entry = open && R[open];
  const weakCols = [
    {
      key: "path",
      label: "Value",
      render: (w) => html`<span class="cell-strong xr-wrap" data-tip=${w.path}>${paramLabel(w.path)}</span>`,
    },
    { key: "source", label: "Source", render: (w) => html`<span class="row gap-6"><${ProvBadge} source=${w.source} reference=${w.ref} uncertainty=${w.uncertainty} />${SOURCE_LABEL[w.source] || humanize(w.source)}</span>` },
    {
      key: "assumptions",
      label: "Assumption",
      render: (w) =>
        (w.assumptions || []).length
          ? html`<div class="stack gap-2 xr-assume-cell">${(w.assumptions || []).map((a) => html`<button key=${a} type="button" class="link-btn small" onClick=${() => setOpen(a)}>${shortText(R[a], a)}</button>`)}</div>`
          : null,
    },
    { key: "ref", label: "Reference", render: (w) => html`<span class="small xr-wrap">${readable(w.ref)}</span>` },
  ];
  return html`<div class="stack gap-24">
    <div class="xr-chooser"><${PointChooser} d=${d} uc=${uc} scenario=${scenario} id=${id} onPick=${pick} /></div>
    ${s.loading && !p
      ? html`<${Loading} label="Evaluating the design…" minHeight=${240} />`
      : s.error
        ? html`<${ErrorPanel} title="The design could not be evaluated" error=${s.error} onRetry=${s.reload} />`
        : p
          ? html`
              <${Card}
                title=${html`Sources of ${fmtInt(p.trust ? p.trust.n_parameters : 0)} values<${InfoTip} text=${`Where the values behind ${p.name || "this design"} come from. The trust level is the weakest source among the important values.`} />`}
                actions=${p.trust ? html`<${Badge} variant="outline">Trust: ${humanize(p.trust.level)}</${Badge}>` : null}
              >
                <div class="xr-sources">
                  ${SOURCES.map(
                    (k) => html`<div class=${cx("xr-source", !(p.trust && p.trust.counts && p.trust.counts[k]) && "is-zero")} key=${k}>
                      <${ProvBadge} source=${k} />
                      <span class="xr-source-count num">${fmtInt((p.trust && p.trust.counts && p.trust.counts[k]) || 0)}</span>
                      <span class="xr-source-label">${SOURCE_LABEL[k]}</span>
                    </div>`,
                  )}
                </div>
              </${Card}>
              <div class="xr-disclosures">
              <${Details} summary="Assumptions" meta=${`${fmtInt(assumptions.length)}`}>
                ${reg.error ? html`<${Callout} kind="warning" title="The assumption texts could not be loaded">${reg.error.message}</${Callout}>` : null}
                ${assumptions.length
                  ? html`<div class="xr-assumptions">
                      ${assumptions.map(
                        ([a, n]) => html`<button type="button" key=${a} class="xr-assumption" onClick=${() => setOpen(a)} aria-haspopup="dialog">
                          <span class="truncate">${shortText(R[a], a)}</span><span class="xr-assumption-n num">${fmtInt(n)}</span>
                        </button>`,
                      )}
                    </div>`
                  : html`<p class="small muted">No assumption is recorded for this design.</p>`}
              </${Details}>
              <${Details} summary="Weakest values" meta=${`${fmtInt(weakest.length)}`}>
                <div class="stack gap-8">
                  <${Table} columns=${weakCols} rows=${allWeak ? weakest : weakest.slice(0, WEAK_SHOWN)} rowKey="path" empty="No weak value is listed." ariaLabel="Weakest values" class="xr-wide" />
                  ${weakest.length > WEAK_SHOWN
                    ? html`<div><${Button} size="sm" variant="ghost" onClick=${() => setAllWeak(!allWeak)}>${allWeak ? `Show first ${WEAK_SHOWN}` : `Show all ${fmtInt(weakest.length)}`}</${Button}></div>`
                    : null}
                </div>
              </${Details}>
              </div>
            `
          : null}
    <${Dialog} open=${!!open} title=${entry ? shortText(entry, open) : "Assumption"} onClose=${() => setOpen(null)} footer=${html`<${Button} onClick=${() => setOpen(null)}>Close</${Button}>`}>
      ${entry
        ? html`<div class="stack gap-12">
            <p>${readable(entry.text)}</p>
            <${KeyValue}
              dense
              items=${[
                entry.section ? ["Topic", plain(String(entry.section).replace(/^[A-Z](?:\.?\d+)*\.?\s+/, "")).replace(/`/g, "")] : null,
                entry.status ? ["Status", plain(String(entry.status)).replace(/`/g, "")] : null,
              ]}
            />
          </div>`
        : html`<p class="muted">This assumption has no recorded text.</p>`}
    </${Dialog}>
  </div>`;
}

