/**
 * The parts of the study report (study step 6) that hold everything the study steps keep out of sight: the model's
 * layer table, the hardware and its roofline (both latencies), the use case's requirements and the workloads it
 * assumed, how the model joined it (cross-check, operators), the exploration settings, the recommendation (why,
 * what would change it, robustness, trust, partner IP, portfolio gaps) and the five best alternatives.
 * Every part is plain report markup (headings, paragraphs, lists, tables), so the print view and the Markdown
 * download (domToMarkdown in report_common.js) carry the same content.
 *
 * Exports
 *   REPORT_SECTIONS                     [{id, label, group, slow, engine}] the parts of the study report, in order
 *   Part{id, kicker, title, children, engine}   one report part (section#rp-<id>)
 *   SummaryPart{study, model, rows, point, rec, summary}
 *   LayerTablePart{model}
 *   HardwarePart{rows, archs, error}
 *   UseCasePart{study, detail, preview}
 *   AttachPart{study}
 *   ExplorationPart{study, summary, defaults, profile}
 *   RecommendationPart{study, summary, point, defaults}
 *   AlternativesPart{summary, alts}
 *   ReportToc{sections}                 the contents list printed at the top of the document
 */
import { html } from "../../lib/preact.js";
import { DASH, fmtBytes, fmtDateAbs, fmtElapsed, fmtEnergy, fmtFlopRate, fmtFlops, fmtInt, fmtIntensity, fmtNum, fmtPct, fmtPower, fmtShape, fmtTime, isNum, plural } from "../../lib/format.js";
import { plainOr, pointName } from "../../lib/airchitec.js";
import { PartHead } from "./report_common.js";
import { topCriteria, valueWords, words } from "./uc_common.js";
import {
  fmtMetric,
  humanize,
  metricLabel,
  paramLabel,
  patternLabel,
  policyLabel,
  profileName,
  readable,
  sentences,
  openNeeds,
  PARTNER_SENTENCE,
  tierLabel,
  usePartnerWords,
} from "./results_common.js";
import { classLabel } from "./data_common.js";

export const REPORT_SECTIONS = [
  { id: "summary", label: "Summary", group: "study" },
  { id: "model", label: "Model analysis", group: "model" },
  { id: "layers", label: "Layers", group: "model" },
  { id: "hardware", label: "Hardware and roofline", group: "model" },
  { id: "usecase", label: "Use case", group: "engine" },
  { id: "attach", label: "Model in the use case", group: "engine" },
  { id: "exploration", label: "Exploration", group: "engine" },
  { id: "recommendation", label: "Recommendation", group: "engine" },
  { id: "alternatives", label: "Alternatives", group: "engine" },
  { id: "yourip", label: "With your IP", group: "engine", own: true },
  { id: "profile", label: "Engine: use-case profile", group: "engine", engine: true },
  { id: "dse", label: "Engine: exploration results", group: "engine", engine: true },
  { id: "fit", label: "Engine: fit across use cases", group: "engine", engine: true, slow: true },
];

// ------------------------------------------------------------------------------------------------ markup helpers
export function Part({ id, kicker, title, engine, children }) {
  return html`<section class="report-part" id=${`rp-${id}`} data-part=${id} data-engine=${engine ? id : undefined}>
    <${PartHead} kicker=${kicker} title=${title} />
    ${children}
  </section>`;
}

function Props({ items }) {
  const rows = items.filter(Boolean);
  if (!rows.length) return null;
  return html`<div class="prose-table"><table class="report-props"><tbody>
    ${rows.map(([k, v], i) => html`<tr key=${i}><th>${k}</th><td>${v === null || v === undefined || v === "" ? DASH : v}</td></tr>`)}
  </tbody></table></div>`;
}

function Grid({ head, rows, align = [] }) {
  return html`<div class="prose-table"><table>
    <thead><tr>${head.map((h, i) => html`<th key=${i} align=${align[i] || undefined}>${h}</th>`)}</tr></thead>
    <tbody>${rows.map((r, i) => html`<tr key=${i}>${r.map((c, j) => html`<td key=${j} align=${align[j] || undefined}>${c === null || c === undefined || c === "" ? DASH : c}</td>`)}</tr>`)}</tbody>
  </table></div>`;
}

const H3 = ({ children }) => html`<h3>${children}</h3>`;
const Empty = ({ children }) => html`<p class="report-empty-part">${children}</p>`;
const ms = (v) => (isNum(v) ? fmtTime(v / 1000) : DASH);
const sentence = (t) => {
  const x = String(t || "").trim();
  if (!x) return "";
  const first = x.charAt(0).toUpperCase() + x.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
};

export function ReportToc({ sections }) {
  return html`<nav class="report-toc-doc" aria-label="Contents of the report">
    <h2>Contents</h2>
    <ol>${sections.map((s) => html`<li key=${s.id}>${s.label}</li>`)}</ol>
  </nav>`;
}

/** The job row of the study's model in a point detail. */
export function modelJob(point, workloadId) {
  if (!point || !workloadId) return null;
  return (point.jobs || []).find((j) => j.workload === workloadId || j.job === workloadId) || null;
}

function jobUtil(job) {
  const list = (job && job.assignment) || [];
  const t = list.reduce((a, l) => a + (isNum(l.time_us) ? l.time_us : 0), 0);
  if (!t) return null;
  return list.reduce((a, l) => a + (isNum(l.time_us) && isNum(l.utilisation) ? l.time_us * l.utilisation : 0), 0) / t;
}

function engineName(p, id) {
  const e = [...((p && p.engines) || []), ...((p && p.nonai) || [])].find((x) => x.instance_id === id);
  return e ? e.name || e.card : readable(id);
}

// ------------------------------------------------------------------------------------------------ summary
export function SummaryPart({ study, model, rows, point, rec, summary }) {
  const m = model;
  const job = modelJob(point, study.workload_id || (study.attach || {}).workload_id);
  const units = (summary && summary.metric_units) || {};
  const pm = (point && point.metrics) || {};
  const name = point ? point.name : rec ? pointName(summary && summary.names && summary.names[rec.point_id], rec.point_id) : study.recommended;
  const kpis = [
    ["Operations per inference", m ? fmtFlops(m.operations) : DASH],
    job && isNum(job.latency_ms) ? ["Latency on the design", ms(job.latency_ms)] : rows && rows[0] ? [`Latency on ${rows[0].architecture}`, isNum(rows[0].latency_s) ? fmtTime(rows[0].latency_s) : DASH] : null,
    isNum(pm.power_mw) ? ["Design power", fmtMetric("power_mw", pm.power_mw, units)] : null,
    isNum(pm.area_mm2) ? ["Design area", fmtMetric("area_mm2", pm.area_mm2, units)] : null,
  ].filter(Boolean);
  return html`<${Part} id="summary" kicker="Study" title="Summary">
    <div class="report-kpis">
      ${kpis.map(([label, value]) => html`<div key=${label} class="report-kpi"><div class="report-kpi-label">${label}</div><div class="report-kpi-value">${value}</div></div>`)}
    </div>
    <${Props}
      items=${[
        ["Model", m ? `${m.name}${m.input_shape ? ` · input ${fmtShape(m.input_shape)}` : ""}` : study.model_name || "None"],
        ["Hardware compared", (rows || []).map((r) => r.architecture).join(", ") || (study.architecture_ids || []).join(", ") || "None"],
        ["Use case", study.use_case_name || study.use_case || "Not chosen"],
        study.use_case
          ? [
              "Model in the use case",
              `${study.mode === "add" ? "Added alongside" : "Replaces the assumed AI workload"}${isNum(study.rate) ? ` · ${fmtNum(study.rate, 4)} inferences/s` : ""}${isNum(study.deadline_ms) ? ` · deadline ${fmtNum(study.deadline_ms, 4)} ms` : ""}${study.precision && study.precision.value ? ` · ${study.precision.value}` : ""}`,
            ]
          : null,
        ["Attached", (study.attach || {}).status === "done" ? `Yes${study.attach.at ? `, ${fmtDateAbs(study.attach.at)}` : ""}` : "No"],
        ["Exploration", study.exploration ? `${humanize(study.exploration.status || "none")}${study.exploration.finished_at ? `, ${fmtDateAbs(study.exploration.finished_at)}` : ""}` : "Not run"],
        name ? [point && !point.feasible ? "Best design found" : "Recommended architecture", `${name}${point && point.variant ? ` (${point.variant})` : ""}`] : null,
        point ? ["Meets every requirement", point.feasible ? "Yes" : "No"] : null,
        job
          ? [
              "Your model on it",
              isNum(job.latency_ms)
                ? `${ms(job.latency_ms)} per inference${isNum(study.deadline_ms) ? ` (deadline ${fmtNum(study.deadline_ms, 4)} ms)` : ""}${isNum(jobUtil(job)) ? `, ${fmtPct(jobUtil(job), 0)} utilisation` : ""}`
                : "Does not meet its rate or deadline",
            ]
          : null,
      ]}
    />
  </${Part}>`;
}

// ------------------------------------------------------------------------------------------------ model
export function LayerTablePart({ model }) {
  const layers = (model && model.layers) || [];
  const types = [...((model && model.type_breakdown) || [])].sort((a, b) => (b.ops || 0) - (a.ops || 0));
  const total = types.reduce((s, r) => s + (r.ops || 0), 0) || 1;
  const share = (x) => (x > 0 && x < 0.0005 ? "< 0.1%" : fmtPct(x, 1));
  const uncounted = Object.entries((model && model.uncounted_layer_types) || {});
  return html`<${Part} id="layers" kicker="Model" title="Layers">
    ${types.length
      ? html`<${H3}>By type</${H3}>
          <${Grid}
            head=${["Layer type", "Layers", "Operations", "Share", "Memory traffic"]}
            align=${[null, "right", "right", "right", "right"]}
            rows=${types.map((r) => [r.type, fmtInt(r.count), fmtFlops(r.ops), share((r.ops || 0) / total), fmtBytes(r.memory_bytes)])}
          />`
      : null}
    ${uncounted.length ? html`<p>Layer types not counted: ${uncounted.map(([t, n]) => `${t} × ${fmtInt(n)}`).join(", ")}.</p>` : null}
    ${layers.length
      ? html`<${H3}>Layer by layer (${fmtInt(layers.length)})</${H3}>
          <${Grid}
            head=${["#", "Layer", "Type", "Input → output", "Operations", "Memory traffic", "Intensity"]}
            align=${["right", null, null, null, "right", "right", "right"]}
            rows=${layers.map((l, i) => [
              isNum(l.index) ? fmtInt(l.index + 1) : fmtInt(i + 1),
              html`<code>${l.name}</code>`,
              l.type,
              `${l.input_shape ? fmtShape(l.input_shape) : DASH} → ${l.output_shape ? fmtShape(l.output_shape) : DASH}`,
              fmtFlops(l.ops),
              fmtBytes(l.memory_bytes),
              fmtIntensity(l.arithmetic_intensity),
            ])}
          />`
      : html`<${Empty}>No per-layer data for this model.</${Empty}>`}
  </${Part}>`;
}

const BOUND = { compute: "Compute", memory: "Memory" };

export function HardwarePart({ rows, archs, error }) {
  return html`<${Part} id="hardware" kicker="Model" title="Hardware and roofline">
    ${error
      ? html`<${Empty}>The roofline could not be computed: ${error.message || String(error)}</${Empty}>`
      : !rows
        ? html`<${Empty}>Computing…</${Empty}>`
        : !rows.length
          ? html`<${Empty}>No hardware is chosen for this study.</${Empty}>`
          : html`
              <${H3}>Latency</${H3}>
              <${Grid}
                head=${["Hardware", "Compute time", "Memory time", "Latency (whole model)", "Latency (layer by layer)", "Inferences/s", "Bound by"]}
                align=${[null, "right", "right", "right", "right", "right", null]}
                rows=${rows.map((r) => [
                  r.architecture,
                  ms(r.compute_time_ms),
                  ms(r.memory_time_ms),
                  isNum(r.latency_s) ? fmtTime(r.latency_s) : DASH,
                  ms(r.latency_layerwise_ms),
                  isNum(r.latency_s) && r.latency_s > 0 ? fmtNum(1 / r.latency_s) : DASH,
                  BOUND[r.bottleneck] || DASH,
                ])}
              />
              <p class="report-note">
                Whole model: the model on the roofline, compute and memory traffic overlapping perfectly. Layer by layer: each layer bounded
                separately, without fusion. Peak compute is 2 operations per multiply-accumulate unit and cycle.
              </p>
              <${H3}>Energy and utilisation</${H3}>
              <${Grid}
                head=${["Hardware", "Energy per inference", "Average power", "Attainable", "Utilisation", "Intensity vs ridge"]}
                align=${[null, "right", "right", "right", "right", "right"]}
                rows=${rows.map((r) => [
                  r.architecture,
                  fmtEnergy(r.energy_j),
                  fmtPower(r.avg_power_w),
                  fmtFlopRate(r.attainable_ops),
                  fmtPct(r.hw_utilization, 1),
                  isNum(r.arithmetic_intensity) && isNum(r.ridge_point) ? `${fmtNum(r.arithmetic_intensity)} vs ${fmtNum(r.ridge_point)} FLOP/B` : DASH,
                ])}
              />
              ${(archs || []).length
                ? html`<${H3}>Hardware parameters</${H3}>
                    <${Grid}
                      head=${["Hardware", "Peak compute", "Memory bandwidth", "Ridge point", "Energy per op / byte", "Source"]}
                      align=${[null, "right", "right", "right", "right", null]}
                      rows=${archs.map((a) => [
                        a.name,
                        fmtFlopRate(a.peak_compute),
                        isNum(a.memory_bandwidth) ? `${fmtNum(a.memory_bandwidth / 1e9)} GB/s` : DASH,
                        fmtIntensity(a.ridge_point),
                        `${isNum(a.energy_per_op) ? `${fmtNum(a.energy_per_op * 1e12)} pJ` : DASH} / ${isNum(a.energy_per_byte) ? `${fmtNum(a.energy_per_byte * 1e12)} pJ` : DASH}`,
                        a.source ? humanize(a.source) : a.kind ? humanize(a.kind) : DASH,
                      ])}
                    />
                    ${archs.some((a) => a.notes)
                      ? html`<ul>${archs.filter((a) => a.notes).map((a) => html`<li key=${a.id}><strong>${a.name}</strong>: ${a.notes}</li>`)}</ul>`
                      : null}`
                : null}
            `}
  </${Part}>`;
}

// ------------------------------------------------------------------------------------------------ use case
export function UseCasePart({ study, detail, preview }) {
  if (!study.use_case) {
    return html`<${Part} id="usecase" kicker="Use case" title="Use case"><${Empty}>No use case is chosen yet.</${Empty}></${Part}>`;
  }
  const p = detail ? detail.profile || {} : null;
  const top = p ? topCriteria((p.heatmap || []).map((h) => ({ key: h.key, importance: h.importance && h.importance.value })), 8) : [];
  const host = detail && detail.host;
  const wl = (preview && preview.assumed_workloads) || [];
  const replaces = new Set((preview && preview.would_replace) || []);
  const reqs = (p && p.requirements) || [];
  const needs = (p && p.function_needs) || [];
  return html`<${Part} id="usecase" kicker="Use case" title=${study.use_case_name || study.use_case}>
    ${!detail
      ? html`<${Empty}>Reading the use case…</${Empty}>`
      : html`
          <${Props}
            items=${[
              ["Id", study.use_case],
              ["Owner", detail.owner_label || (p.owner && p.owner.value)],
              ["Status", p.status && p.status.value ? String(p.status.value).toLowerCase() : null],
              ["Platform", detail.platform ? words(detail.platform) : null],
              ["Host core", host ? `${host.name || host.id}${host.frequency && isNum(host.frequency.value) ? ` · ${fmtNum(host.frequency.value, 4)} ${host.frequency.unit}` : ""}` : null],
              ["Readiness", (detail.incomplete || []).length ? `Incomplete: ${detail.incomplete.map((r) => plainOr(String(r))).join("; ")}` : "Ready to explore"],
              ["Requirements", `${fmtInt(reqs.length)} (${plural(reqs.filter((r) => (r.filters || []).length).length, "hard filter")})`],
              ["Function needs", `${fmtInt(needs.length)} (${fmtInt(needs.filter((n) => n.kind === "required").length)} required)`],
            ]}
          />
          ${top.length
            ? html`<${H3}>Most important criteria</${H3}>
                <${Grid} head=${["Criterion", "Importance"]} align=${[null, "right"]} rows=${top.map((c) => [words(c.key), fmtPct(c.importance, 1)])} />`
            : null}
          ${(p.constraints || []).length
            ? html`<${H3}>Constraints</${H3}>
                <${Grid}
                  head=${["Constraint", "Value"]}
                  rows=${p.constraints.map((c) => [words(c.name), `${valueWords(c.value && c.value.value)}${c.value && c.value.unit && c.value.unit !== "1" ? ` ${c.value.unit}` : ""}`])}
                />`
            : null}
        `}
    <${H3}>${preview && preview.attached ? "Workloads it assumed before your model" : "Workloads it assumes"}</${H3}>
    ${!preview
      ? html`<${Empty}>Reading the workloads…</${Empty}>`
      : html`<${Grid}
          head=${["Workload", "Kind", "Role", "Rate", "Deadline", "With your model"]}
          align=${[null, null, null, "right", "right", null]}
          rows=${wl.map((w) => [
            html`${w.name} <code>${w.id}</code>`,
            w.has_layers ? `Neural network, ${plural(w.layers, "layer")}` : "Work items",
            w.role,
            isNum(w.rate) ? `${fmtNum(w.rate, 4)} /s` : DASH,
            isNum(w.deadline_ms) ? `${fmtNum(w.deadline_ms, 4)} ms` : DASH,
            study.mode !== "add" && replaces.has(w.id) ? "Replaced" : "Stays",
          ])}
        />`}
  </${Part}>`;
}

export function AttachPart({ study }) {
  const a = study.attach || {};
  if (a.status !== "done") {
    return html`<${Part} id="attach" kicker="Use case" title="Model in the use case">
      <${Empty}>${a.status === "failed" ? `Attaching failed: ${a.error || "no reason given"}.` : "The model is not attached to the use case yet."}</${Empty}>
    </${Part}>`;
  }
  const cc = a.crosscheck || {};
  const unsupported = Object.entries(a.unsupported || {});
  const skipped = Object.entries(a.skipped || {});
  const ratio = isNum(cc.ratio) ? cc.ratio : null;
  const differs = ratio !== null && Math.abs(ratio - 1) > 0.02;
  return html`<${Part} id="attach" kicker="Use case" title="Model in the use case">
    <${Props}
      items=${[
        ["How it joins", study.mode === "add" ? "Added alongside the use case's workloads" : "Replaces the AI workloads the use case assumed"],
        (a.replaced || []).length ? ["Replaced workloads", a.replaced.join(", ")] : null,
        ["Rate", isNum(study.rate) ? `${fmtNum(study.rate, 4)} inferences/s${study.rate_basis ? ` (${sentence(study.rate_basis)})` : ""}` : null],
        ["Deadline", isNum(study.deadline_ms) ? `${fmtNum(study.deadline_ms, 4)} ms${study.deadline_basis ? ` (${sentence(study.deadline_basis)})` : ""}` : "None"],
        ["Precision", study.precision && study.precision.value ? `${study.precision.value}${study.precision.basis ? ` (${study.precision.basis})` : ""}` : null],
        ["Workload id", a.workload_id ? html`<code>${a.workload_id}</code>` : null],
        ["Layers imported", isNum(a.layers) ? fmtInt(a.layers) : null],
        ["Attached", a.at ? fmtDateAbs(a.at) : null],
        a.outdated ? ["Note", "The study's settings changed after the model was attached."] : null,
      ]}
    />
    <${H3}>Operation count cross-check</${H3}>
    <${Grid}
      head=${["VeloArch (PyTorch analysis)", "Exploration engine (ONNX)", "Ratio"]}
      align=${["right", "right", "right"]}
      rows=${[[isNum(cc.veloarch_ops) ? fmtFlops(cc.veloarch_ops) : DASH, isNum(cc.airchitec_ops) ? fmtFlops(cc.airchitec_ops) : DASH, ratio !== null ? `${ratio.toFixed(ratio >= 10 ? 1 : 3)}×` : DASH]]}
    />
    <p class="report-note">
      ${differs
        ? "The counts differ: the ONNX export can fuse or split layers, the engine can read a layer type differently (grouped or transposed convolutions), or the analysis was partial. The exploration uses the engine's count."
        : "Both tools count 2 operations per multiply-accumulate over the convolution and linear layers of the whole input; the exploration uses the engine's count."}
      ${cc.text ? ` ${sentence(plainOr(cc.text))}` : ""}
    </p>
    ${unsupported.length || skipped.length
      ? html`<${H3}>Operators</${H3}>
          <${Grid}
            head=${["Operator", "Count", "Treatment"]}
            align=${[null, "right", null]}
            rows=${[
              ...unsupported.map(([op, n]) => [html`<code>${op}</code>`, fmtInt(n), "Not supported: left out of the cost (results are optimistic if it carries real work)"]),
              ...skipped.map(([op, n]) => [html`<code>${op}</code>`, fmtInt(n), "Skipped: no compute cost"]),
            ]}
          />`
      : null}
    ${(a.warnings || []).length ? html`<${H3}>Import notes</${H3}><ul>${a.warnings.map((w, i) => html`<li key=${i}>${plainOr(String(w))}</li>`)}</ul>` : null}
  </${Part}>`;
}

// ------------------------------------------------------------------------------------------------ exploration
export function ExplorationPart({ study, summary, defaults, info }) {
  const e = study.exploration;
  if (!e) {
    return html`<${Part} id="exploration" kicker="Exploration" title="Exploration"><${Empty}>No exploration has run for this study yet.</${Empty}></${Part}>`;
  }
  const ds = (summary && summary.design_space) || {};
  const prof = ds.profile || {};
  const counts = (summary && summary.counts) || {};
  const dur = e.started_at && e.finished_at ? (new Date(e.finished_at) - new Date(e.started_at)) / 1000 : null;
  const names = (summary && summary.objective_names) || {};
  return html`<${Part} id="exploration" kicker="Exploration" title="Exploration">
    <${Props}
      items=${[
        ["Status", humanize(e.status || "unknown")],
        e.error ? ["Error", plainOr(String(e.error))] : null,
        ["Started", e.started_at ? fmtDateAbs(e.started_at) : null],
        ["Finished", e.finished_at ? fmtDateAbs(e.finished_at) : null],
        isNum(dur) ? ["Duration", fmtElapsed(dur)] : null,
        ["Design-space profile", `${profileName(prof.name || (info && info.airchitec && info.airchitec.profile))}${prof.description ? ` (${prof.description})` : ""}`],
        ["Sensitivity samples", isNum(e.samples) ? (e.samples === 0 ? "0 (robustness not assessed)" : fmtInt(e.samples)) : defaults && isNum(defaults.samples) ? `${fmtInt(defaults.samples)} (engine default)` : null],
        ["Seed", isNum(e.seed) ? String(e.seed) : isNum(prof.seed) ? `${prof.seed} (profile)` : defaults && isNum(defaults.seed) ? `${defaults.seed} (engine default)` : null],
        (summary && summary.objectives) ? ["Objectives", summary.objectives.map((k) => names[k] || metricLabel(k).toLowerCase()).join(", ")] : null,
        isNum(counts.points) ? ["Designs evaluated", `${fmtInt(counts.points)} (${fmtInt(counts.feasible || 0)} meet every requirement, ${fmtInt(counts.front || 0)} on the Pareto front)`] : null,
        summary && summary.stale ? ["Note", "The inputs changed after this exploration: run it again for current results."] : null,
      ]}
    />
    ${(ds.stages || []).length
      ? html`<${H3}>Stages</${H3}>
          <${Grid}
            head=${["Stage", "Candidates", "Filtered", "Equivalent", "Points"]}
            align=${[null, "right", "right", "right", "right"]}
            rows=${ds.stages.map((s) => [`${s.stage}. ${s.name}`, fmtInt(s.candidates), fmtInt(s.filtered), fmtInt(s.equivalent), fmtInt(s.points)])}
          />`
      : null}
    ${ds.method ? html`<p class="report-note">${sentence(readable(ds.method))}</p>` : null}
  </${Part}>`;
}

function decidedText(list) {
  return (list || [])
    .map((x) => {
      const [kind, key] = String(x).split(":");
      return kind === "objective" && key ? metricLabel(key).toLowerCase() : humanize(x).toLowerCase();
    })
    .join(", ");
}

const SOURCES = ["measured", "calibrated", "partner", "document", "estimate", "assumption"];

export function RecommendationPart({ study, summary, point, defaults }) {
  const partnerWords = usePartnerWords();
  const recs = (summary && summary.recommendations) || [];
  const rec = recs[0];
  if (!summary || !rec) {
    return html`<${Part} id="recommendation" kicker="Results" title="Recommendation">
      <${Empty}>${summary ? "No design meets every requirement, so nothing is recommended." : "No exploration has finished for this study yet."}</${Empty}>
    </${Part}>`;
  }
  const names = summary.names || {};
  const units = summary.metric_units || {};
  const p = point;
  const m = (p && p.metrics) || ((summary.top || []).find((t) => t.id === rec.point_id) || {}).metrics || {};
  const why = sentences(readable(rec.explanation, names)).filter((t) => partnerWords || !PARTNER_SENTENCE.test(t));
  const change = (rec.what_would_change || []).map((w) => readable(String(w), names));
  const job = modelJob(p, study.workload_id || (study.attach || {}).workload_id);
  const s = summary.sensitivity;
  const sc = s && (s.candidates || []).find((x) => x.point_id === rec.point_id);
  const trust = p && p.trust;
  const metricKeys = ["latency_ms", "latency_ratio", "rate_load", "throughput_margin", "power_mw", "power_leakage_mw", "power_work_mw", "power_clock_mw", "area_mm2", "interconnect_load", "host_core_load", "interference", "score"];
  return html`<${Part} id="recommendation" kicker="Results" title="Recommendation">
    ${p && !p.feasible ? html`<p><strong>No design meets every requirement.</strong> The design below is the best one found; the violations are listed.</p>` : null}
    ${p && openNeeds(p.notes).length ? html`<p><strong>Needs an IP for:</strong> ${openNeeds(p.notes).join(", ")}. No IP in this library provides these.</p>` : null}
    <${Props}
      items=${[
        [p && !p.feasible ? "Best design found" : "Recommended architecture", p ? p.name : pointName(names[rec.point_id], rec.point_id)],
        p && p.variant ? ["Variant", p.variant] : null,
        ["Meets every requirement", p ? (p.feasible ? "Yes" : `No: ${(p.violations || []).map((v) => readable(String(v), names)).join("; ")}`) : DASH],
        ["Rank", `1${summary.counts && isNum(summary.counts.points) ? ` of ${fmtInt(summary.counts.points)} designs` : ""}`],
        tierLabel(rec.tier, partnerWords) ? ["Tier", tierLabel(rec.tier, partnerWords)] : null,
        p ? ["Integration", `${patternLabel(p.pattern)} · non-AI realised by ${policyLabel(p.policy).toLowerCase()}`] : null,
        rec.runner_up ? ["Runner-up", pointName(names[rec.runner_up], rec.runner_up)] : null,
        (rec.decided_by || []).length ? ["Decided by", humanize(decidedText(rec.decided_by))] : null,
        ["Point id", html`<code>${rec.point_id}</code>`],
      ]}
    />
    <${H3}>Key metrics</${H3}>
    <${Grid}
      head=${["Metric", "Value"]}
      align=${[null, "right"]}
      rows=${metricKeys.filter((k) => isNum(m[k])).map((k) => [metricLabel(k), fmtMetric(k, m[k], units)])}
    />
    <${H3}>Your model on this architecture</${H3}>
    ${job
      ? html`<${Props}
          items=${[
            ["Workload", html`${study.model_name || "Your model"} <code>${job.workload}</code>`],
            ["Rate", isNum(job.rate) ? `${fmtNum(job.rate, 4)} /s` : null],
            ["Latency", isNum(job.latency_ms) ? ms(job.latency_ms) : `Not met: ${(job.reasons || []).map((r) => readable(String(r), names)).join("; ")}`],
            ["Deadline", isNum(study.deadline_ms) ? `${fmtNum(study.deadline_ms, 4)} ms${isNum(job.latency_ms) ? (job.latency_ms <= study.deadline_ms ? " (met)" : " (missed)") : ""}` : "None"],
            ["Utilisation", isNum(jobUtil(job)) ? fmtPct(jobUtil(job), 0) : null],
            ["Bottleneck", job.bottleneck ? engineName(p, job.bottleneck) : null],
            ["Traffic per run", job.traffic_bytes ? `${fmtBytes(job.traffic_bytes.system)} system · ${fmtBytes(job.traffic_bytes.dram)} DRAM` : null],
            ["Layers mapped", (job.assignment || []).length ? `${fmtInt(job.assignment.length)} on ${[...new Set(job.assignment.map((x) => engineName(p, x.engine)))].join(", ")}` : null],
          ]}
        />`
      : html`<${Empty}>${p ? "Your model is not among the design's workloads." : "Reading the design…"}</${Empty}>`}
    ${p && (p.jobs || []).length > 1
      ? html`<${H3}>All workloads on this design</${H3}>
          <${Grid}
            head=${["Workload", "Role", "Rate", "Latency", "Utilisation", "Bottleneck"]}
            align=${[null, null, "right", "right", "right", null]}
            rows=${p.jobs.map((j) => [j.job, humanize(j.role), isNum(j.rate) ? `${fmtNum(j.rate, 3)}/s` : DASH, isNum(j.latency_ms) ? ms(j.latency_ms) : "Not met", isNum(jobUtil(j)) ? fmtPct(jobUtil(j), 0) : DASH, j.bottleneck ? engineName(p, j.bottleneck) : DASH])}
          />`
      : null}
    <${H3}>Why this design</${H3}>
    <ul>${why.map((t, i) => html`<li key=${i}>${t}</li>`)}</ul>
    ${change.length ? html`<${H3}>What would change it</${H3}><ul>${change.map((t, i) => html`<li key=${i}>${sentence(t)}</li>`)}</ul>` : null}
    ${(rec.boot_checks || []).length
      ? html`<${H3}>Boot checks</${H3}>
          <${Grid}
            head=${["Check", "Time", "Deadline", "Result"]}
            align=${[null, "right", "right", null]}
            rows=${rec.boot_checks.map((b) => [readable(String(b.what || "").replace(/ x /g, " × ")), `${fmtNum(b.time_s, 3)} s`, `${fmtNum(b.deadline_s, 3)} s`, b.ok ? "In time" : "Too slow"])}
          />`
      : null}
    <${H3}>Robustness</${H3}>
    ${sc
      ? html`<${Props}
          items=${[
            ["Samples", fmtInt(s.samples)],
            ["Ranks first", fmtPct(sc.p_first, 0)],
            ["Meets every requirement", fmtPct(sc.p_feasible, 0)],
            ["Mean rank", fmtNum(sc.mean_rank, 3)],
            ["Ranking", s.stable === null || s.stable === undefined ? "Stability not assessed" : s.stable ? `Stable${defaults && isNum(defaults.stable_share) ? ` (first in at least ${fmtPct(defaults.stable_share, 0)} of the samples)` : ""}` : "Not stable"],
          ]}
        />`
      : html`<p>Not assessed: this exploration ran without sensitivity samples.</p>`}
    ${trust
      ? html`<${H3}>Trust</${H3}>
          <p>Trust level <strong>${humanize(trust.level)}</strong>, the weakest source among the ${fmtInt(trust.n_basis || trust.n_parameters)} important values${isNum(trust.max_relative_uncertainty) ? `; largest relative uncertainty ${fmtPct(trust.max_relative_uncertainty, 0)}` : ""}.</p>
          <${Grid} head=${["Source", "Values"]} align=${[null, "right"]} rows=${SOURCES.map((k) => [humanize(k), fmtInt((trust.counts || {})[k] || 0)])} />
          ${(trust.weakest || []).length
            ? html`<p>Weakest values (first ${fmtInt(Math.min(10, trust.weakest.length))} of ${fmtInt(trust.weakest.length)}): ${trust.weakest.slice(0, 10).map((w) => paramLabel(typeof w === "string" ? w : w.path)).join("; ")}.</p>`
            : null}`
      : null}
    ${p && (p.partner_ips || []).length
      ? html`<${H3}>${partnerWords ? "Partner IP" : "Your IP"}</${H3}>
          <${Grid}
            head=${["IP", "Partner", "Role", "Connects to", "Interfaces"]}
            rows=${p.partner_ips.map((r) => [r.name || r.card, r.partner, readable(String(r.role || "")), `${humanize(r.attach) || DASH} (${patternLabel(r.pattern)})`, (r.interfaces || []).map((x) => String(x).toUpperCase()).join(", ")])}
          />`
      : null}
    ${partnerWords && rec.partner_needed
      ? html`<p>Partner IP is needed for this use case${rec.best_partner ? `; the best design made of partner IP is ${pointName(names[rec.best_partner.point_id], rec.best_partner.point_id)} (rank ${fmtInt(rec.best_partner.rank)})` : ""}.</p>`
      : null}
    ${partnerWords && (summary.portfolio_gaps || []).length
      ? html`<${H3}>Gaps of the IP portfolio</${H3}>
          <${Grid} head=${["Demand", "Function", "Reason"]} rows=${summary.portfolio_gaps.map((g) => [g.demand_id, humanize(g.function), sentence(readable(String(g.reason || "")))])} />`
      : null}
    ${p && (p.platform_notes || []).length ? html`<${H3}>Platform notes</${H3}><ul>${p.platform_notes.map((n, i) => html`<li key=${i}>${sentence(readable(n))}</li>`)}</ul>` : null}
  </${Part}>`;
}

/** The visitor's own IP cards and the best designs that use them (own = pages/dse/own_ip.js withYourIPRows()). */
export function YourIPPart({ own, summary }) {
  const cards = (own && own.cards) || [];
  const rows = (own && own.rows) || [];
  const units = (summary && summary.metric_units) || {};
  return html`<${Part} id="yourip" kicker="Results" title="With your IP">
    <${Props} items=${cards.map((c) => [c.name || c.id, [classLabel(c.class), c.partner].filter(Boolean).join(" · ")])} />
    ${!own
      ? html`<${Empty}>Loading…</${Empty}>`
      : !rows.length
        ? html`<${Empty}>No explored design uses it.</${Empty}>`
        : html`<${Grid}
            head=${["Rank", "Design", "Feasible", "Latency", "Power", "Area"]}
            align=${["right", null, null, "right", "right", "right"]}
            rows=${rows.map((r) => [
              fmtInt(r.rank),
              `${r.name || r.id}${r.variant ? ` (${r.variant})` : ""}`,
              r.feasible ? "Yes" : "No",
              fmtMetric("latency_ms", (r.metrics || {}).latency_ms, units),
              fmtMetric("power_mw", (r.metrics || {}).power_mw, units),
              fmtMetric("area_mm2", (r.metrics || {}).area_mm2, units),
            ])}
          />
          <p class="report-note">${rows.some((r) => r.feasible) ? `The best ${rows.length === 1 ? "design" : `${rows.length} designs`} using your IP.` : "None meets every requirement."}</p>`}
  </${Part}>`;
}

export function AlternativesPart({ summary, alts }) {
  const rows = (alts && alts.rows) || (summary && summary.top) || [];
  const units = (summary && summary.metric_units) || {};
  return html`<${Part} id="alternatives" kicker="Results" title="Alternatives">
    ${!summary
      ? html`<${Empty}>No exploration has finished for this study yet.</${Empty}>`
      : !rows.length
        ? html`<${Empty}>No alternatives.</${Empty}>`
        : html`<${Grid}
            head=${["Rank", "Design", "Feasible", "Latency", "Power", "Area", "Score"]}
            align=${["right", null, null, "right", "right", "right", "right"]}
            rows=${rows.slice(0, 5).map((r) => [
              fmtInt(r.rank),
              `${r.name || r.id}${r.variant ? ` (${r.variant})` : ""}`,
              r.feasible ? "Yes" : "No",
              fmtMetric("latency_ms", (r.metrics || {}).latency_ms, units),
              fmtMetric("power_mw", (r.metrics || {}).power_mw, units),
              fmtMetric("area_mm2", (r.metrics || {}).area_mm2, units),
              fmtMetric("score", (r.metrics || {}).score, units),
            ])}
          />
          <p class="report-note">The five best designs by score (lower is better)${summary.counts && isNum(summary.counts.front) ? `; ${fmtInt(summary.counts.front)} designs lie on the Pareto front` : ""}.</p>`}
  </${Part}>`;
}
