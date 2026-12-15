/**
 * The results of one use case's exploration: Recommendation | Alternatives (Pareto, All points, Compare) |
 * Details (Diagram, Sensitivity, Trust). Shared by the study's Results step and Library › Explorations › <use case>.
 * The Recommendation is one headline card (name, verdict, at most four numbers, block-diagram button), at most one
 * one-line callout, and closed disclosures for everything else (why, what would change it, your model, close
 * alternatives, robustness, trust, partner IP, portfolio gaps, reference design).
 *
 *   <${ResultsView} uc scenario view sel hrefFor(view, sel) rerunHref renderModel({d, point, rec}) ucs />
 *     view        "recommendation" | "pareto" | "points" | "compare" | "diagram" | "sensitivity" | "trust"
 *                 (results_common.viewFromPath turns an address part such as "alternatives/pareto" into a view)
 *     sel         up to three selected design point ids (kept in ?sel=)
 *     hrefFor     builds the address of a view with a selection
 *     rerunHref   where "Run again" leads (the study's Exploration step, or the library run panel)
 *     renderTop   optional: a block right under the recommended design (the study's "With your IP"), ({d, rec})
 *     renderModel optional: an extra closed disclosure under the recommendation (the study's "Your model on this
 *                 architecture"); it renders its own <Details>
 *     notice      optional {text, tip}: a short warning in the facts line (e.g. "Earlier run")
 *     highlight   optional workload id marked "Your model" in the workloads of a design
 *
 * Exports: ResultsView, SelectionBar, RESULT_TABS
 */
import { html } from "../../lib/preact.js";
import { navigate, setQuery } from "../../lib/router.js";
import { DASH, fmtInt, fmtNum, fmtPct, isNum } from "../../lib/format.js";
import { PointName, TrustChip, pointName } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Details,
  EmptyState,
  ErrorPanel,
  Icon,
  IconButton,
  InfoTip,
  KeyValue,
  Loading,
  RelTime,
  Stat,
  Table,
  Tabs,
  cx,
  icon,
} from "../../lib/components.js";
import {
  Meter,
  Verdict,
  airGet,
  cached,
  fmtMetric,
  humanize,
  isIncomplete,
  isNoRun,
  isShare,
  metricLabel,
  profileName,
  readable,
  sentences,
  tierLabel,
  useDefaults,
  usePartnerWords,
  PARTNER_SENTENCE,
  usePoints,
  useWorkloadNames,
  fnLabel,
  useRunsList,
  useSummary,
} from "./results_common.js";
import { Pareto, PointsTable, Compare } from "./results_alternatives.js";
import { DiagramTab, Sensitivity, Trust, PartnerIPs } from "./results_details.js";
import { useApi } from "../../lib/api.js";

export const RESULT_TABS = [
  { id: "recommendation", label: "Recommendation", icon: "award" },
  { id: "alternatives", label: "Alternatives", icon: "chart-scatter" },
  { id: "details", label: "Details", icon: "list" },
];
const PARTS = {
  alternatives: [
    { id: "pareto", label: "Pareto front" },
    { id: "points", label: "All designs" },
    { id: "compare", label: "Compare" },
  ],
  details: [
    { id: "diagram", label: "Diagram" },
    { id: "sensitivity", label: "Sensitivity" },
    { id: "trust", label: "Trust" },
  ],
};
const topOf = (view) => Object.keys(PARTS).find((k) => PARTS[k].some((p) => p.id === view)) || "recommendation";

// ------------------------------------------------------------------------------------------------ selection
function useNames(sel, d, scenario) {
  const missing = sel.filter((id) => !(d && d.names && d.names[id]));
  const key = missing.join(",");
  const r = useApi(
    () => (key ? cached(`${scenario}|names|${key}`, () => airGet(`/api/names?ids=${encodeURIComponent(key)}`, scenario), 120000) : Promise.resolve({})),
    [scenario, key],
  );
  return { ...((d && d.names) || {}), ...(r.data || {}) };
}

export function SelectionBar({ sel, d, scenario, setSel, go }) {
  const names = useNames(sel, d, scenario);
  if (!sel.length) return null;
  return html`<div class="xr-selbar" role="region" aria-label="Selected designs">
    <div class="xr-selbar-label"><${Icon} name="git-compare" size=${15} /><span>${sel.length} of 3 selected</span></div>
    <div class="xr-selbar-chips">
      ${sel.map(
        (id) => html`<span class="xr-chip" key=${id} data-tip=${id}>
          <span class="truncate">${pointName(names[id], id)}</span>
          <button type="button" class="xr-chip-x" aria-label=${`Remove ${pointName(names[id], id)} from the selection`} onClick=${() => setSel(sel.filter((x) => x !== id))}>
            <${Icon} name="x" size=${12} />
          </button>
        </span>`,
      )}
    </div>
    <div class="xr-selbar-actions">
      <${Button} size="sm" variant="primary" icon="git-compare" disabled=${sel.length < 2} title=${sel.length < 2 ? "Select at least two designs" : null} onClick=${() => go("compare", sel)}>Compare</${Button}>
      <${Button} size="sm" icon="network" onClick=${() => go("diagram", sel)}>Diagram</${Button}>
      <${Button} size="sm" variant="ghost" onClick=${() => setSel([])}>Clear</${Button}>
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ header facts
function RunMeta({ d, written, notice }) {
  const c = d.counts || {};
  const s = d.sensitivity;
  const profile = d.design_space && d.design_space.profile && d.design_space.profile.name;
  const more = [
    `${fmtInt(c.front)} on the Pareto front`,
    profile ? `${profileName(profile)} profile` : null,
    s ? `Sensitivity: ${fmtInt(s.samples)} samples, seed ${s.seed}` : "No sensitivity analysis",
  ]
    .filter(Boolean)
    .join(" · ");
  const items = [
    html`<span><b>${fmtInt(c.points)}</b> designs</span>`,
    html`<span><b>${fmtInt(c.feasible)}</b> feasible</span>`,
    written ? html`<span>Explored <${RelTime} value=${written} /><${InfoTip} text=${more} label="About this exploration" /></span>` : html`<span>${more}</span>`,
    notice ? html`<span class="status status-warning" data-tip=${notice.tip}><${Icon} name="history" size=${14} />${notice.text}</span>` : null,
  ].filter(Boolean);
  return html`<div class="xr-meta">${items.map((it, i) => html`<span class="xr-meta-item" key=${i}>${it}</span>`)}</div>`;
}

// ------------------------------------------------------------------------------------------------ recommendation
function statParts(k, v, units) {
  if (!isNum(v)) return [DASH, ""];
  if (isShare(k)) return [fmtNum(v * 100, v * 100 < 10 ? 2 : 3), "%"];
  const text = fmtMetric(k, v, units);
  const i = text.lastIndexOf(" ");
  return i > 0 ? [text.slice(0, i), text.slice(i + 1)] : [text, ""];
}

function intervalHint(k, p, units) {
  const iv = p && p.intervals && p.intervals[k];
  if (!iv || !isNum(iv[0]) || !isNum(iv[1])) return null;
  const lo = fmtMetric(k, iv[0], units);
  const hi = fmtMetric(k, iv[1], units);
  return lo === hi ? null : `Range ${lo} – ${hi}`;
}

// at most four numbers: latency (against the deadline), power, area, and the busiest engine's load
const HERO_KEYS = ["latency_ms", "power_mw", "area_mm2", "rate_load", "interconnect_load", "host_core_load"];

function heroHint(k, m, units) {
  if (k === "latency_ms" && isNum(m.latency_ratio) && m.latency_ratio > 0 && isNum(m.latency_ms)) {
    const deadline = fmtMetric("latency_ms", m.latency_ms / m.latency_ratio, units);
    return m.latency_ratio >= 2 ? `${fmtNum(m.latency_ratio, 3)}× the ${deadline} deadline` : `${fmtPct(m.latency_ratio, 0)} of ${deadline} deadline`;
  }
  return null;
}

function decidedText(list) {
  return (list || [])
    .map((x) => {
      const [kind, key] = String(x).split(":");
      return key ? (kind === "objective" ? metricLabel(key) : humanize(key)).toLowerCase() : humanize(x).toLowerCase();
    })
    .join(", ");
}

const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many || `${one}s`}`;

function robustOf(d, pid) {
  const s = d.sensitivity;
  const c = s && (s.candidates || []).find((x) => x.point_id === pid);
  if (!c) return { c: null, meta: "Not assessed" };
  const stable = s.stable === null || s.stable === undefined ? null : s.stable;
  return { c, meta: `${stable === null ? "" : stable ? "Stable · " : "Not stable · "}first in ${fmtPct(c.p_first, 0)}` };
}

function Robustness({ d, pid, defaults }) {
  const s = d.sensitivity;
  const { c } = robustOf(d, pid);
  if (!c) return html`<p class="small muted">Not assessed: run the exploration with samples above 0.</p>`;
  const share = defaults && isNum(defaults.stable_share) ? defaults.stable_share : null;
  const best = [...(s.candidates || [])].sort((a, b) => b.p_first - a.p_first)[0];
  return html`<div class="xr-robust">
    <p class="small muted">Uncertain values varied over ${fmtInt(s.samples)} samples.</p>
    <div class="xr-robust-meters">
      <${Meter} label="Ranks first" value=${c.p_first} />
      <${Meter} label="Meets every requirement" value=${c.p_feasible} />
    </div>
    <div class="xr-robust-facts">
      <span>Mean rank <b class="num">${fmtNum(c.mean_rank, 3)}</b></span>
      ${s.stable === null || s.stable === undefined
        ? html`<span class="status status-muted"><${Icon} name="circle-help" size=${14} />Stability not assessed</span>`
        : s.stable
          ? html`<span class="status"><${Icon} name="circle-check" size=${14} />Stable ranking</span>`
          : html`<span class="status status-warning"><${Icon} name="triangle-alert" size=${14} />Ranking not stable</span>`}
      ${share !== null ? html`<${InfoTip} text=${`Stable means first in at least ${fmtPct(share, 0)} of the samples.`} />` : null}
    </div>
    ${best && best.point_id !== pid
      ? html`<p class="small muted">Most often first: <${PointName} n=${d.names && d.names[best.point_id]} id=${best.point_id} inline /> (${fmtPct(best.p_first, 0)}).</p>`
      : null}
  </div>`;
}

function Hero({ d, rec, p, onDiagram }) {
  const partnerWords = usePartnerWords();
  const units = d.metric_units || {};
  const m = (p && p.metrics) || {};
  const feasible = p ? p.feasible : d.counts && d.counts.feasible > 0;
  const nViol = p ? (p.violations || []).length : 0;
  const keys = HERO_KEYS.filter((k) => isNum(m[k])).slice(0, 4);
  const name = p ? p.name : pointName(d.names && d.names[rec.point_id], rec.point_id);
  const variant = p ? p.variant : d.names && d.names[rec.point_id] && d.names[rec.point_id][1];
  return html`<section class="card xr-hero" aria-labelledby="xr-hero-title">
    <div class="xr-hero-head">
      <div class="xr-hero-text">
        <div class="xr-eyebrow">Recommended architecture</div>
        <h2 class="xr-hero-title" id="xr-hero-title" data-tip=${rec.point_id}>${name}</h2>
        ${variant ? html`<div class="xr-hero-variant">${variant}</div>` : null}
        <div class="xr-hero-tags">
          <${Verdict}
            ok=${feasible}
            okText="Meets every requirement"
            badText=${nViol ? `Violates ${plural(nViol, "requirement")}` : "Violates a requirement"}
          />
          ${rec.tier === "reference" && partnerWords ? html`<${Badge} variant="outline" title="Generic IP or the core alone, not partner IP">${tierLabel(rec.tier)}</${Badge}>` : null}
        </div>
      </div>
      <div class="xr-hero-actions">
        <${Button} icon="network" onClick=${() => onDiagram(rec.point_id)}>Block diagram</${Button}>
      </div>
    </div>
    ${keys.length
      ? html`<div class="stat-grid xr-hero-stats">
          ${keys.map((k) => {
            const [value, unit] = statParts(k, m[k], units);
            return html`<${Stat} key=${k} label=${metricLabel(k)} value=${value} unit=${unit} hint=${heroHint(k, m, units)} title=${[k === "rate_load" ? "Of the busiest engine" : null, intervalHint(k, p, units)].filter(Boolean).join(" · ") || null} />`;
          })}
        </div>`
      : null}
  </section>`;
}

/** Everything the engine says about the recommendation, as one list of short bullets. */
function WhyThis({ d, rec, onToggle, sel }) {
  const partnerWords = usePartnerWords();
  const why = sentences(readable(rec.explanation, d.names)).filter((t) => partnerWords || !PARTNER_SENTENCE.test(t));
  const notes = [];
  if (d.counts && d.counts.points > 0 && d.counts.feasible === 0) notes.push("No design meets every requirement: the ranking is among the designs that violate the fewest. All designs lists what each one violates.");
  if (d.gap && partnerWords) notes.push(`No feasible design built from partner IP runs the AI work the host core cannot.${rec.tier === "reference" ? " The recommendation is a reference design." : ""}`);
  if (d.partner_needed === false && partnerWords) {
    notes.push(`${d.has_ai_jobs === false ? "The use case has no AI workload" : "The host core alone runs every AI workload at its rate and deadline"}, so all designs are ranked by score.`);
  }
  return html`<div class="stack gap-12">
    ${notes.length ? html`<ul class="xr-why">${notes.map((t, i) => html`<li key=${`n${i}`}>${t}</li>`)}</ul>` : null}
    ${why.length ? html`<ul class="xr-why">${why.map((t, i) => html`<li key=${i}>${t}</li>`)}</ul>` : null}
    <${KeyValue}
      dense
      items=${[
        rec.runner_up
          ? [
              "Runner-up",
              html`<span class="row row-wrap gap-6"><${PointName} n=${d.names && d.names[rec.runner_up]} id=${rec.runner_up} inline />
                <button type="button" class="link-btn small" onClick=${() => onToggle(rec.runner_up)}>${sel.includes(rec.runner_up) ? "Selected" : "Compare"}</button></span>`,
            ]
          : null,
        rec.decided_by && rec.decided_by.length ? ["Decided by", humanize(decidedText(rec.decided_by))] : null,
        partnerWords && d.best_partner && d.best_partner.point_id && d.best_partner.point_id !== rec.point_id
          ? ["Best with partner IP", html`<span><${PointName} n=${d.names && d.names[d.best_partner.point_id]} id=${d.best_partner.point_id} inline /> (rank ${fmtInt(d.best_partner.rank)})</span>`]
          : null,
        ...(rec.boot_checks || []).map((b) => [
          "Boot check",
          html`<span class="row row-wrap gap-6">${readable(String(b.what || "").replace(/ x /g, " × "))}: ${fmtNum(b.time_s, 3)} s of ${fmtNum(b.deadline_s, 3)} s
            <${Verdict} ok=${b.ok} okText="In time" badText="Too slow" /></span>`,
        ]),
      ]}
    />
  </div>`;
}

function Others({ d, recs, byId, sel, onToggle, onDiagram }) {
  const partnerWords = usePartnerWords();
  const units = d.metric_units || {};
  const metric = (k) => ({
    key: k,
    label: metricLabel(k),
    align: "right",
    render: (r) => {
      const p = byId.get(r.point_id);
      return p ? fmtMetric(k, p.metrics[k], units) : null;
    },
  });
  const columns = [
    { key: "rank", label: "Rank", align: "right", width: 64 },
    {
      key: "design",
      label: "Design",
      render: (r) => {
        const p = byId.get(r.point_id);
        const why = sentences(readable(r.explanation, d.names)).filter((t) => partnerWords || !PARTNER_SENTENCE.test(t));
        const change = (r.what_would_change || []).map((w) => readable(String(w), d.names));
        const c = d.sensitivity && (d.sensitivity.candidates || []).find((x) => x.point_id === r.point_id);
        return html`<div class="stack gap-4 xr-design-cell">
          <span class="row row-wrap gap-6">
            <${PointName} n=${p || (d.names && d.names[r.point_id])} id=${r.point_id} />
            ${p && !p.feasible ? html`<${Verdict} ok=${false} badText="Infeasible" />` : null}
          </span>
          ${why.length || change.length || c || (r.decided_by && r.decided_by.length)
            ? html`<details class="xr-more">
                <summary>Why this rank</summary>
                <div class="stack gap-8 mt-8">
                  ${r.decided_by && r.decided_by.length ? html`<p class="small muted">Behind the design above on ${decidedText(r.decided_by)}.</p>` : null}
                  ${why.length ? html`<ul class="xr-why">${why.map((t, i) => html`<li key=${i}>${t}</li>`)}</ul>` : null}
                  ${change.length
                    ? html`<div><div class="xr-side-title">What would change it</div><ul class="xr-why">${change.map((t, i) => html`<li key=${i}>${t}</li>`)}</ul></div>`
                    : null}
                  ${c ? html`<p class="small muted">With uncertain values varied: ranks first in ${fmtPct(c.p_first, 0)} of the samples, meets every requirement in ${fmtPct(c.p_feasible, 0)}, mean rank ${fmtNum(c.mean_rank, 3)}.</p>` : null}
                </div>
              </details>`
            : null}
        </div>`;
      },
    },
    metric("latency_ms"),
    metric("power_mw"),
    metric("area_mm2"),
    {
      key: "actions",
      label: "",
      align: "right",
      render: (r) => html`<div class="row gap-4 row-end">
        <${IconButton} size="sm" icon="network" label="Block diagram" onClick=${() => onDiagram(r.point_id)} />
        <${IconButton} size="sm" icon=${sel.includes(r.point_id) ? icon("check") : icon("git-compare")} pressed=${sel.includes(r.point_id)} label=${sel.includes(r.point_id) ? "Selected for comparison" : "Select for comparison"} onClick=${() => onToggle(r.point_id)} />
      </div>`,
    },
  ];
  return html`<${Table} columns=${columns} rows=${recs} rowKey="point_id" ariaLabel="Close alternatives" class="xr-wide xr-others" />`;
}

function ReferenceDesign({ d, r1, byId, sel, onToggle, onDiagram }) {
  const ref = d.reference_line;
  const a = byId.get(r1);
  const b = byId.get(ref.point_id);
  const units = d.metric_units || {};
  const keys = [...(d.objectives || []), "latency_ms"].filter((k, i, all) => all.indexOf(k) === i && a && b && (isNum(a.metrics[k]) || isNum(b.metrics[k])));
  const rows = keys.map((k) => ({ k, a: a.metrics[k], b: b.metrics[k] }));
  const better = (x, y) => isNum(x) && isNum(y) && x < y;
  const bd = (d.recommendations[0] || {}).better_designs;
  const columns = [
    { key: "k", label: "Metric", render: (r) => metricLabel(r.k) },
    {
      key: "a",
      label: "Recommended",
      align: "right",
      render: (r) => html`<span class=${cx("num", better(r.a, r.b) && "strong")}>${fmtMetric(r.k, r.a, units)}</span>`,
    },
    {
      key: "b",
      label: "Reference",
      align: "right",
      render: (r) => html`<span class=${cx("num", better(r.b, r.a) && "strong")}>${fmtMetric(r.k, r.b, units)}</span>`,
    },
  ];
  return html`<div class="grid-2 xr-ref">
    <div class="stack gap-12 small">
      <div class="row row-wrap gap-8">
        <${PointName} n=${b || (d.names && d.names[ref.point_id])} id=${ref.point_id} />
        <span class="muted">Rank ${fmtInt(ref.rank)}${ref.feasible === false ? " · violates a requirement" : ""}</span>
      </div>
      <div class="row gap-6">
        <${Button} size="sm" icon="network" onClick=${() => onDiagram(ref.point_id)}>Diagram</${Button}>
        <${Button} size="sm" variant=${sel.includes(ref.point_id) ? "primary" : "secondary"} icon=${sel.includes(ref.point_id) ? icon("check") : icon("git-compare")} onClick=${() => onToggle(ref.point_id)}>
          ${sel.includes(ref.point_id) ? "Selected" : "Compare"}
        </${Button}>
      </div>
      ${bd
        ? html`<p class="muted">${bd.n_dominating
            ? `${fmtInt(bd.n_dominating)} reference ${bd.n_dominating === 1 ? "design is" : "designs are"} at least as good as the recommendation on every objective.`
            : "No reference design is at least as good as the recommendation on every objective."}
          ${isNum(bd.n_better_score) && isNum(bd.n_feasible) ? ` ${fmtInt(bd.n_better_score)} of ${fmtInt(bd.n_feasible)} feasible designs have a better overall score.` : ""}</p>`
        : null}
      ${ref.comparison ? html`<p class="muted">${readable(ref.comparison, d.names)}</p>` : null}
    </div>
    ${rows.length ? html`<${Table} dense columns=${columns} rows=${rows} rowKey="k" ariaLabel="Recommended design against the reference design" />` : null}
  </div>`;
}

function Gaps({ d, scenario }) {
  const wl = useWorkloadNames(scenario);
  const gaps = d.portfolio_gaps || [];
  const real = gaps.filter((g) => !g.uncarded);
  const uncarded = gaps.filter((g) => g.uncarded);
  const columns = [
    {
      key: "function",
      label: "Function",
      render: (g) => html`<div class="stack gap-2"><span class="cell-strong">${humanize(g.function || g.demand_id)}</span>${String(g.demand_id).includes("/")
        ? html`<span class="small muted">${fnLabel(g.demand_id, wl)}</span>`
        : null}</div>`,
    },
    { key: "reason", label: "Why it is a gap", render: (g) => html`<span class="xr-wrap">${readable([g.reason, g.note].filter(Boolean).join("; "), d.names, wl)}</span>` },
  ];
  return html`<div class="stack gap-12">
    ${real.length ? html`<${Table} columns=${columns} rows=${real} rowKey="demand_id" ariaLabel="Gaps in the partner IP portfolio" />` : null}
    ${uncarded.length
      ? html`<div>
          <div class="xr-side-title">Described by partner IP without a data card</div>
          <ul class="xr-why">${uncarded.map((g) => html`<li key=${g.demand_id}><b>${humanize(g.function || g.demand_id)}</b>: ${readable(g.note || g.reason, d.names, wl)}</li>`)}</ul>
        </div>`
      : null}
  </div>`;
}

function RecPartnerIPs({ pid, scenario, uc, own }) {
  const s = usePoints(uc, pid ? [pid] : [], scenario);
  const wl = useWorkloadNames(scenario);
  const p = s.data[0];
  // own: the visitor's IP in the design, as its own disclosure, or nothing when the design uses none
  if (own) return p ? html`<${PartnerIPs} p=${p} wl=${wl} />` : null;
  return s.loading && !p
    ? html`<${Loading} label="Loading…" minHeight=${60} />`
    : s.error
      ? html`<${ErrorPanel} title="The design could not be evaluated" error=${s.error} onRetry=${s.reload} />`
      : p
        ? html`<${PartnerIPs} p=${p} wl=${wl} bare />`
        : null;
}

function Recommendation({ d, uc, scenario, sel, onToggle, onDiagram, renderModel, renderTop, quiet }) {
  const defaults = useDefaults();
  const partnerWords = usePartnerWords();
  const recs = d.recommendations || [];
  if (!recs.length) {
    return html`<${EmptyState} icon="award" title="No recommendation" description="No design could be ranked." />`;
  }
  const byId = new Map((d.top || []).map((p) => [p.id, p]));
  const rec = recs[0];
  const p1 = byId.get(rec.point_id);
  const noFeasible = d.counts && d.counts.points > 0 && d.counts.feasible === 0;
  // one callout at most, one line: what the user must not miss
  const callout = quiet
    ? null
    : noFeasible
      ? html`<${Callout} kind="warning" title="No design meets every requirement" />`
      : null;
  // partner-IP status is secondary (nothing to act on): it is the Partner IP disclosure's meta
  const partnerMeta = d.gap ? "None feasible with partner AI" : d.partner_needed === false ? "Not needed" : null;
  const change = (rec.what_would_change || []).map((w) => readable(typeof w === "string" ? w : String(w), d.names));
  const trust = p1 && p1.trust_level ? { level: p1.trust_level, n_parameters: p1.n_parameters, counts: p1.trust_counts || {}, weakest: [] } : null;
  const ref = d.reference_line;
  const gaps = d.portfolio_gaps || [];
  return html`<div class="stack gap-16">
    ${callout}
    <${Hero} d=${d} rec=${rec} p=${p1} onDiagram=${onDiagram} />
    ${renderTop ? renderTop({ d, rec }) : null}
    <div class="xr-disclosures">
      ${renderModel ? renderModel({ d, rec, point: p1 }) : null}
      <${Details} summary="Why this design" meta=${rec.decided_by && rec.decided_by.length ? `Decided by ${decidedText(rec.decided_by)}` : null}>
        <${WhyThis} d=${d} rec=${rec} onToggle=${onToggle} sel=${sel} />
      </${Details}>
      ${change.length
        ? html`<${Details} summary="What would change it" meta=${`${change.length}`}>
            <ul class="xr-why">${change.map((w, i) => html`<li key=${i}>${w}</li>`)}</ul>
          </${Details}>`
        : null}
      ${recs.length > 1
        ? html`<${Details} summary="Close alternatives" meta=${`${recs.length - 1}`}>
            <${Others} d=${d} recs=${recs.slice(1)} byId=${byId} sel=${sel} onToggle=${onToggle} onDiagram=${onDiagram} />
          </${Details}>`
        : null}
      <${Details} summary="Robustness" meta=${robustOf(d, rec.point_id).meta}>
        <${Robustness} d=${d} pid=${rec.point_id} defaults=${defaults.data} />
      </${Details}>
      ${trust
        ? html`<${Details} summary="Trust" meta=${humanize(trust.level)}>
            <div class="row row-wrap gap-12">
              <${TrustChip} trust=${trust} />
              <${Button} size="sm" variant="ghost" iconRight="arrow-right" onClick=${() => onDiagram && onDiagram(rec.point_id, "trust")}>Open trust</${Button}>
            </div>
          </${Details}>`
        : null}
      ${partnerWords
        ? html`<${Details} summary="Partner IP" meta=${partnerMeta}>
            <${RecPartnerIPs} pid=${rec.point_id} scenario=${scenario} uc=${uc} />
          </${Details}>`
        : html`<${RecPartnerIPs} pid=${rec.point_id} scenario=${scenario} uc=${uc} own />`}
      ${partnerWords && gaps.length
        ? html`<${Details} summary="Portfolio gaps" meta=${`${gaps.length}`}>
            <${Gaps} d=${d} scenario=${scenario} />
          </${Details}>`
        : null}
      ${partnerWords && ref && ref.point_id && ref.point_id !== rec.point_id
        ? html`<${Details} summary="Reference design" meta="Best without partner IP">
            <${ReferenceDesign} d=${d} r1=${rec.point_id} byId=${byId} sel=${sel} onToggle=${onToggle} onDiagram=${onDiagram} />
          </${Details}>`
        : null}
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ the view
export function ResultsView({ uc, scenario, view, sel, hrefFor, rerunHref, renderModel, renderTop, ucLabel, highlight, notice }) {
  const s = useSummary(uc, scenario);
  const runs = useRunsList(scenario);
  const d = s.data;
  const top = topOf(view);
  const current = top === "recommendation" ? "recommendation" : view;

  const go = (nextView, nextSel = sel) => navigate(hrefFor(nextView, nextSel));
  const setSel = (list) => setQuery({ sel: list.slice(-3).join(",") });
  const toggle = (id) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id].slice(-3));
  const onDiagram = (id, where = "diagram") => go(where, [id, ...sel.filter((x) => x !== id)].slice(0, 3));

  if (s.loading && !d) return html`<${Loading} label="Loading the results…" minHeight=${240} />`;
  if (s.error && !d) {
    if (isNoRun(s.error)) {
      return html`<${EmptyState}
        icon="chart-scatter"
        title="Not explored yet"
        action=${rerunHref ? html`<${Button} variant="primary" icon="play" href=${rerunHref}>Run exploration</${Button}>` : null}
      />`;
    }
    if (isIncomplete(s.error)) {
      return html`<${Callout} kind="warning" title="This use case is incomplete" actions=${rerunHref ? html`<${Button} size="sm" href=${rerunHref}>Back</${Button}>` : null}>
        ${readable(s.error.message)}
      </${Callout}>`;
    }
    return html`<${ErrorPanel} title="The results could not be loaded" error=${s.error} onRetry=${s.reload} />`;
  }
  if (!d) return null;
  const written = ((runs.data || []).find((r) => r.uc === uc) || {}).written;

  return html`<div class="xr-results">
    <${RunMeta} d=${d} written=${written} notice=${notice} />
    ${d.stale
      ? html`<${Callout}
          kind="warning"
          title=${html`The data changed since this exploration<${InfoTip} text=${`${fmtInt((d.stale_inputs || []).length)} ${(d.stale_inputs || []).length === 1 ? "input differs" : "inputs differ"}. The ranking and tables show the stored exploration; diagrams, comparisons and trust use the current data.`} />`}
          class="mb-16"
          actions=${rerunHref ? html`<${Button} size="sm" icon="refresh-cw" href=${rerunHref}>Run again</${Button}>` : null}
        />`
      : null}
    <div class="xr-tabs">
      <${Tabs} tabs=${RESULT_TABS} value=${top} onChange=${(t) => go(t === "recommendation" ? "recommendation" : PARTS[t][0].id)} ariaLabel="Results" />
      ${PARTS[top]
        ? html`<${Tabs} variant="pill" class="xr-subtabs" tabs=${PARTS[top]} value=${current} onChange=${(v) => go(v)} ariaLabel=${top === "alternatives" ? "Alternatives" : "Details"} />`
        : null}
    </div>
    <${SelectionBar} sel=${sel} d=${d} scenario=${scenario} setSel=${setSel} go=${go} />
    <div class="xr-view">
      ${current === "recommendation"
        ? html`<${Recommendation} d=${d} uc=${uc} scenario=${scenario} sel=${sel} onToggle=${toggle} onDiagram=${onDiagram} renderModel=${renderModel} renderTop=${renderTop} quiet=${!!d.stale} />`
        : current === "pareto"
          ? html`<${Pareto} d=${d} uc=${uc} scenario=${scenario} sel=${sel} onToggle=${toggle} setSel=${setSel} go=${go} />`
          : current === "points"
            ? html`<${PointsTable} d=${d} uc=${uc} scenario=${scenario} sel=${sel} onToggle=${toggle} />`
            : current === "compare"
              ? html`<${Compare} d=${d} uc=${uc} scenario=${scenario} sel=${sel} setSel=${setSel} go=${go} />`
              : current === "diagram"
                ? html`<${DiagramTab} d=${d} uc=${uc} scenario=${scenario} sel=${sel} go=${go} highlight=${highlight} />`
                : current === "sensitivity"
                  ? html`<${Sensitivity} d=${d} rerunHref=${rerunHref} />`
                  : html`<${Trust} d=${d} uc=${uc} scenario=${scenario} sel=${sel} go=${go} />`}
    </div>
  </div>`;
}

