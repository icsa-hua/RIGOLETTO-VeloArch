/**
 * The analysis of one model (GET /api/models/{id}), decluttered (spec §10): four KPI tiles, at most one warning line,
 * the operations-by-layer-type chart; the layer table, the analysis notes and the source (precision, files, load
 * notes) sit in closed Details sections. Used by study step 1 and the library model page. The study report shows
 * all of it in full.
 *
 * Exports
 *   AnalysisView{model, sourceExtra, after}   model = the detail record (with layers); `after` = more Details
 *                                    sections appended to the closed group (e.g. the library's studies/packages)
 *   ModelKpis{model}                 4 tiles: operations, memory traffic, intensity, parameters
 *   ModelCallouts{model}             one line: the partial-analysis warning, or "n notes" that opens the notes
 *   analysisNotes(model)             [{kind, title, text}] every note of the analysis
 */
import { html, useMemo, useState } from "../../lib/preact.js";
import { Chart } from "../../lib/charts.js";
import { DASH, fmtBytes, fmtDateAbs, fmtFlops, fmtInt, fmtIntensity, fmtNum, fmtPct, fmtShape, isNum, plural } from "../../lib/format.js";
import { Button, Callout, Card, CopyButton, Details, EmptyState, InfoTip, KeyValue, Stat, Table } from "../../lib/components.js";
import { partialReason, taskLabel } from "./common.js";

const LAYER_PAGE = 100;

function splitUnit(text) {
  const s = String(text || DASH);
  const i = s.lastIndexOf(" ");
  return i > 0 ? [s.slice(0, i), s.slice(i + 1)] : [s, ""];
}

export function ModelKpis({ model }) {
  const [flops, flopsUnit] = splitUnit(fmtFlops(model.operations));
  const [mem, memUnit] = splitUnit(fmtBytes(model.memory_bytes));
  const ai = isNum(model.arithmetic_intensity) ? model.arithmetic_intensity : model.memory_bytes > 0 ? model.operations / model.memory_bytes : null;
  const params = isNum(model.params) ? splitUnit(fmtCount(model.params)) : [DASH, ""];
  return html`<div class="stat-grid velo-kpis">
    <${Stat} label="Operations" value=${flops} unit=${flopsUnit} title="Per inference (1 multiply-accumulate = 2 FLOPs)" />
    <${Stat} label="Memory traffic" value=${mem} unit=${memUnit} title="Input, weights and layer outputs per inference" />
    <${Stat} label="Intensity" value=${isNum(ai) ? fmtNum(ai) : DASH} unit=${isNum(ai) ? "FLOP/B" : ""} title="Arithmetic intensity: operations per byte of memory traffic" />
    <${Stat} label="Parameters" value=${params[0]} unit=${params[1]} title=${model.kind === "manual" ? "Not known for a model entered by hand" : `${fmtInt(model.params)} parameters · ${plural(model.layer_count || 0, "counted layer")}`} />
  </div>`;
}

/** "1.93 M" for a parameter count (3 significant digits, short unit). */
function fmtCount(n) {
  if (!isNum(n)) return DASH;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${fmtNum(n / 1e9)} B`;
  if (abs >= 1e6) return `${fmtNum(n / 1e6)} M`;
  if (abs >= 1e4) return `${fmtNum(n / 1e3)} k`;
  return fmtInt(n);
}

export function analysisNotes(model) {
  const out = [];
  const reason = partialReason(model);
  if (reason) out.push({ kind: "warning", title: "Partial analysis", text: reason, detail: model.forward_error || null });
  const uncounted = Object.entries(model.uncounted_layer_types || {});
  if (uncounted.length) {
    out.push({
      kind: "info",
      title: "Some layers are not broken down",
      text: `${uncounted.map(([t, n]) => `${t} (${fmtInt(n)})`).join(", ")}: their operations are in the totals, but not in the layer table.`,
    });
  }
  if (isNum(model.coverage) && model.coverage < 0.95 && !reason) {
    out.push({
      kind: "info",
      title: `The layer table covers ${fmtPct(model.coverage)} of the operations`,
      text: "The rest comes from operations outside convolution and linear layers (for example attention or element-wise work).",
    });
  }
  for (const w of (model.warnings || []).filter((x) => !reason || !/forward/i.test(x))) out.push({ kind: "warning", title: "Note", text: w });
  return out;
}

/** At most one line: the partial-analysis warning (must not be missed); other notes live in the "Notes" details. */
export function ModelCallouts({ model }) {
  const reason = partialReason(model);
  if (!reason) return null;
  return html`<${Callout} kind="warning" title="Partial analysis: the totals are incomplete." />`;
}

function NotesList({ notes }) {
  return html`<ul class="velo-notes">
    ${notes.map(
      (n, i) => html`<li key=${i}>
        <span class="velo-note-title">${n.title}</span>
        <span class="velo-note-text">${n.text}</span>
        ${n.detail ? html`<div class="mt-4 small mono velo-error-text">${n.detail}</div>` : null}
      </li>`,
    )}
  </ul>`;
}

function typeChart(model) {
  const types = [...(model.type_breakdown || [])].filter((t) => t.ops > 0).sort((a, b) => b.ops - a.ops);
  const total = types.reduce((s, t) => s + t.ops, 0) || 1;
  const ordered = [...types].reverse();
  const option = {
    grid: { right: 84 },
    xAxis: { type: "value", valueFormatter: fmtFlops },
    yAxis: { type: "category", data: ordered.map((t) => t.type) },
    series: [
      {
        type: "bar",
        name: "Operations",
        data: ordered.map((t) => t.ops),
        label: { show: true, position: "right", formatter: (p) => fmtFlops(p.value) },
      },
    ],
  };
  const table = {
    columns: [
      { key: "type", label: "Layer type" },
      { key: "count", label: "Layers", align: "right", render: (r) => fmtInt(r.count) },
      { key: "ops", label: "Operations", align: "right", render: (r) => fmtFlops(r.ops) },
      { key: "share", label: "Share", align: "right", render: (r) => fmtPct(r.ops / total) },
      { key: "memory_bytes", label: "Memory", align: "right", render: (r) => fmtBytes(r.memory_bytes) },
    ],
    rows: types,
    rowKey: "type",
  };
  return { option, table, count: types.length };
}

function LayersTable({ model }) {
  const [all, setAll] = useState(false);
  const layers = model.layers || [];
  const total = layers.reduce((s, l) => s + (l.ops || 0), 0) || 1;
  const rows = all ? layers : layers.slice(0, LAYER_PAGE);
  const columns = [
    { key: "index", label: "#", align: "right", sortable: true, muted: true, width: 48, render: (l) => l.index + 1, sortValue: (l) => l.index },
    { key: "name", label: "Layer", mono: true, sortable: true, truncate: true, render: (l) => html`<span title=${l.name}>${l.name}</span>` },
    { key: "type", label: "Type", sortable: true },
    { key: "output_shape", label: "Output", mono: true, nowrap: true, render: (l) => (l.output_shape ? fmtShape(l.output_shape) : DASH) },
    { key: "ops", label: "Operations", align: "right", sortable: true, sortFirst: "desc", render: (l) => fmtFlops(l.ops) },
    { key: "share", label: "Share", align: "right", sortable: true, sortFirst: "desc", sortValue: (l) => l.ops, render: (l) => fmtPct((l.ops || 0) / total) },
    { key: "weight_bytes", label: "Weights", align: "right", sortable: true, sortFirst: "desc", render: (l) => fmtBytes(l.weight_bytes) },
    { key: "memory_bytes", label: "Memory", align: "right", sortable: true, sortFirst: "desc", title: "Input, weights and output of the layer", render: (l) => fmtBytes(l.memory_bytes) },
    { key: "arithmetic_intensity", label: "Intensity", align: "right", sortable: true, sortFirst: "desc", title: "Arithmetic intensity: operations per byte", render: (l) => fmtIntensity(l.arithmetic_intensity) },
  ];
  return html`<div class="stack gap-8">
    <${Table}
      columns=${columns}
      rows=${rows}
      rowKey="index"
      dense
      stickyHeader
      maxHeight=${560}
      defaultSort=${{ key: "index", dir: "asc" }}
      empty="No convolution or linear layers were counted."
      ariaLabel="Layers of the model"
    />
    ${layers.length > LAYER_PAGE
      ? html`<div class="row row-between">
          <span class="small muted">${all ? `All ${fmtInt(layers.length)} layers` : `The first ${LAYER_PAGE} of ${fmtInt(layers.length)} layers`}</span>
          <${Button} size="sm" variant="ghost" onClick=${() => setAll(!all)}>${all ? "Show fewer" : "Show all"}</${Button}>
        </div>`
      : null}
  </div>`;
}

function fileText(file) {
  if (!file) return null;
  return html`<span class="velo-file">${file.name}${isNum(file.size) ? html`<span class="muted"> · ${fmtBytes(file.size)}</span>` : null}</span>`;
}

function shaText(sha) {
  if (!sha) return null;
  return html`<span class="inline-code"><code data-tip=${sha}>${sha.slice(0, 12)}</code><${CopyButton} text=${sha} label="Copy the full SHA-256" /></span>`;
}

function SourceList({ model, extra }) {
  const src = model.source || {};
  const items = [
    ["Task", taskLabel(model.task_type)],
    ["Precision", model.precision && model.precision.value ? html`${String(model.precision.value).toUpperCase()}${model.precision.basis ? html`<span class="muted"> · ${model.precision.basis}</span>` : null}` : DASH],
    isNum(model.params) ? ["Parameters", fmtInt(model.params)] : null,
    ["Input shape", model.input_shape ? html`<code>${fmtShape(model.input_shape)}</code>` : DASH],
    model.kind === "sample" ? ["Origin", "Bundled sample"] : model.kind === "manual" ? ["Origin", "Entered by hand"] : ["Origin", "Uploaded"],
    src.weights ? ["Weights", fileText(src.weights)] : null,
    src.weights ? ["SHA-256", shaText(src.weights.sha256)] : null,
    src.code ? ["Class file", fileText(src.code)] : null,
    src.load_method ? ["Loaded as", src.load_method] : null,
    ...(src.load_notes || []).map((n, i) => [i === 0 ? "Notes" : "", n]),
    ["Added", fmtDateAbs(model.created_at)],
    ...(extra || []),
  ].filter(Boolean);
  return html`<${KeyValue} items=${items} dense />`;
}

export function AnalysisView({ model, sourceExtra, after }) {
  const chart = useMemo(() => typeChart(model), [model]);
  const notes = useMemo(() => analysisNotes(model), [model]);
  const manual = model.kind === "manual";
  const layers = model.layers || [];
  return html`<div class="stack gap-16">
    <${ModelKpis} model=${model} />
    <${ModelCallouts} model=${model} />
    ${manual
      ? null
      : html`<${Card} title="Operations by layer type">
          ${chart.count
            ? html`<${Chart}
                option=${chart.option}
                table=${chart.table}
                height=${Math.max(120, 40 * chart.count + 40)}
                ariaLabel="Operations of each layer type"
              />`
            : html`<${EmptyState} compact bare icon="layers" title="No layer types counted" />`}
        </${Card}>`}
    <div class="velo-details">
      ${manual
        ? null
        : html`<${Details} summary="Layers" meta=${plural(layers.length, "counted layer")}>
            <${LayersTable} model=${model} />
          </${Details}>`}
      ${notes.length
        ? html`<${Details} summary="Notes" meta=${plural(notes.length, "note")}>
            <${NotesList} notes=${notes} />
          </${Details}>`
        : null}
      <${Details} summary="Source" meta=${manual ? "entered by hand" : model.kind === "sample" ? "bundled sample" : "uploaded"}>
        <${SourceList} model=${model} extra=${sourceExtra} />
      </${Details}>
      ${after || null}
    </div>
  </div>`;
}
