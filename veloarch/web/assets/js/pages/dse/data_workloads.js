// Library › Workloads: the workloads the exploration engine knows in the current data scope (a study's own data or the
// base data), one workload's characterisation (totals, per-layer chart and tables, work items), its use cases,
// import, assignment, copy/adjust and removal. Routes: #/library/workloads and #/library/workloads/<id>.
import { html, useMemo, useState } from "../../lib/preact.js";
import { downloadBlob } from "../../lib/api.js";
import { DASH, fmtBytes, fmtInt, fmtNum, isNum, plural } from "../../lib/format.js";
import { navigate } from "../../lib/router.js";
import { Chart } from "../../lib/charts.js";
import { OriginBadge, ProvBadge, TrustChip, useAirData } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Card,
  ColumnsMenu,
  Details,
  EmptyState,
  ErrorPanel,
  Loading,
  Menu,
  PageHeader,
  SearchInput,
  Section,
  Segmented,
  Stat,
  Table,
  Toolbar,
  KeyValue,
  confirm,
  icon,
  toast,
  useMediaQuery,
  visibleColumns,
} from "../../lib/components.js";
import {
  FromVeloBadge,
  LIB,
  QVal,
  RemoveDialog,
  ScopeNote,
  WHY,
  engineText,
  errorText,
  fmtAI,
  fmtCount,
  fmtMacRate,
  fmtMacs,
  siParts,
  sourceWord,
  useScope,
  useShownColumns,
  useUseCases,
  useVeloModels,
  useWrite,
  veloArchOrigin,
} from "./data_common.js";
import { AssignDialog, ImportDialog, NewWorkloadDialog } from "./data_workload_parts.js";

export default function WorkloadsPage({ params }) {
  if (params && params.id) return html`<${WorkloadPage} id=${params.id} />`;
  return html`<${WorkloadList} />`;
}

// ------------------------------------------------------------------------------------------------ list
const FILTERS = [
  { value: "all", label: "All" },
  { value: "ai", label: "AI models" },
  { value: "other", label: "Other work" },
  { value: "velo", label: "From VeloArch" },
];

function useGuard() {
  const scope = useScope();
  return async (reason, fn) => {
    const name = await scope.needScenario(reason);
    if (name) fn(name);
  };
}

function UsedBy({ ids, ucs, max = 1 }) {
  if (!ids || !ids.length) return html`<span class="muted">None</span>`;
  const shown = ids.slice(0, max);
  const rest = ids.slice(max);
  return html`<span class="dd-usedby">
    ${shown.map((id) => html`<a key=${id} class="dd-uc-chip" href=${LIB.usecase(id)} data-tip=${ucs.name(id)}>${ucs.name(id)}</a>`)}
    ${rest.length ? html`<span class="dd-uc-more" data-tip=${rest.map((id) => ucs.name(id)).join("\n")}>+${rest.length}</span>` : null}
  </span>`;
}

function WorkloadList() {
  const scope = useScope();
  const guard = useGuard();
  const { data, error, loading, reload } = useAirData("/api/workloads");
  const ucs = useUseCases();
  const velo = useVeloModels();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [dialog, setDialog] = useState(null); // {type: "new"|"import"|"assign"|"remove", workload}
  const [shownCols, setShownCols] = useShownColumns("workloads", ["layers", "macs", "rate", "used_by"]);

  const rows = useMemo(
    () =>
      (Array.isArray(data) ? data : []).map((w) => ({
        ...w,
        fromVelo: veloArchOrigin(w) || !!velo.byWorkload(w.id),
      })),
    [data, velo],
  );
  const q = query.trim().toLowerCase();
  const shown = rows.filter((w) => {
    if (filter === "ai" && !(w.layers > 0)) return false;
    if (filter === "other" && w.layers > 0) return false;
    if (filter === "velo" && !w.fromVelo) return false;
    if (!q) return true;
    const hay = `${w.id} ${w.name || ""} ${(w.used_by || []).map((u) => `${u} ${ucs.name(u)}`).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });
  const ids = useMemo(() => new Set(rows.map((w) => w.id)), [rows]);

  const open = (w) => navigate(LIB.workload(w.id));
  const actions = (w) => [
    { label: "Open", icon: icon("arrow-right"), href: LIB.workload(w.id) },
    { label: "Assign to a use case…", icon: icon("target"), onClick: () => setDialog({ type: "assign", workload: w }) },
    { divider: true },
    {
      label: w.origin === "user" ? "Edit" : "Adjust in this study",
      icon: icon("pencil"),
      onClick: () => guard(WHY.workload, () => navigate(LIB.editWorkload(w.id))),
    },
    { label: "Save as a copy", icon: icon("copy"), onClick: () => guard(WHY.workload, () => navigate(LIB.newWorkload(w.id))) },
    { divider: true },
    {
      label: w.origin === "user" ? "Remove…" : "Hide in this study…",
      icon: icon(w.origin === "user" ? "trash-2" : "eye-off"),
      danger: true,
      onClick: () => guard(WHY.remove, () => setDialog({ type: "remove", workload: w })),
    },
  ];

  const columns = [
    {
      key: "name",
      label: "Workload",
      sortable: true,
      sortValue: (w) => (w.name || w.id).toLowerCase(),
      render: (w) => html`<div class="dd-namecell">
        <div class="row gap-6 row-wrap">
          <a href=${LIB.workload(w.id)} class="dd-name" data-tip=${w.id}>${w.name || w.id}</a>
          ${w.fromVelo ? html`<${FromVeloBadge} />` : null}
          <${OriginBadge} origin=${w.origin} />
        </div>
      </div>`,
    },
    { key: "layers", label: "Layers", align: "right", sortable: true, render: (w) => (w.layers ? fmtInt(w.layers) : html`<span class="dash">${DASH}</span>`) },
    { key: "work_items", label: "Work items", align: "right", sortable: true, render: (w) => (w.work_items ? fmtInt(w.work_items) : html`<span class="dash">${DASH}</span>`) },
    {
      key: "macs",
      label: "MACs / inference",
      title: "Multiply-accumulate operations of one inference, as the exploration engine counts them from the layer shapes",
      align: "right",
      sortable: true,
      render: (w) => (w.macs ? fmtCount(w.macs) : html`<span class="dash">${DASH}</span>`),
    },
    {
      key: "rate",
      label: "Rate",
      align: "right",
      sortable: true,
      sortValue: (w) => (w.rate && isNum(w.rate.value) ? w.rate.value : null),
      render: (w) => html`<${QVal} q=${w.rate} />`,
    },
    {
      key: "used_by",
      label: "Used by",
      sortable: true,
      sortValue: (w) => (w.used_by || []).length,
      sortFirst: "desc",
      render: (w) => html`<${UsedBy} ids=${w.used_by} ucs=${ucs} />`,
    },
    {
      key: "source",
      label: "Source",
      sortable: true,
      render: (w) => (w.source ? html`<span class="row gap-6"><${ProvBadge} source=${w.source} /><span class="muted">${sourceWord[w.source] || w.source}</span></span>` : null),
    },
    {
      key: "actions",
      label: "",
      className: "col-actions",
      render: (w) => html`<${Menu} items=${actions(w)} label=${`Actions for ${w.name || w.id}`} />`,
    },
  ];

  const ai = rows.filter((w) => w.layers > 0).length;
  const fromVelo = rows.filter((w) => w.fromVelo).length;
  const unused = rows.filter((w) => !(w.used_by || []).length).length;
  const shownColumns = visibleColumns(columns, shownCols, ["name"]);

  return html`<${PageHeader}
      title="Workloads"
      description="What use cases ask an architecture to run."
      meta=${html`<${ScopeNote} scope=${scope} />`}
      actions=${html`<${Button} variant="primary" icon="plus" onClick=${() => setDialog({ type: "new" })}>New workload</${Button}>`}
    />
    ${error && !data
      ? html`<${ErrorPanel} title="The workloads could not be loaded" error=${error} onRetry=${reload} />`
      : !data
        ? html`<${Loading} label="Loading the workloads…" />`
        : html`
            <div class="stat-grid dd-stats-4 mb-24">
              <${Stat} label="Workloads" value=${fmtInt(rows.length)} icon="layers" />
              <${Stat} label="AI models" value=${fmtInt(ai)} icon="brain-circuit" title="Workloads with network layers" />
              <${Stat} label="From VeloArch" value=${fmtInt(fromVelo)} icon="boxes" title="Models analysed in VeloArch" />
              <${Stat} label="Not used" value=${fmtInt(unused)} icon="circle-dashed" title="Assigned to no use case" />
            </div>
            <${Toolbar}>
              <${SearchInput} value=${query} onChange=${setQuery} placeholder="Search workloads or use cases" ariaLabel="Search workloads" class="dd-search" />
              <${Segmented} size="sm" value=${filter} onChange=${setFilter} options=${FILTERS} ariaLabel="Show" />
              <span class="dd-count">${shown.length === rows.length ? plural(rows.length, "workload") : `${fmtInt(shown.length)} of ${fmtInt(rows.length)}`}</span>
              <${ColumnsMenu} columns=${columns} shown=${shownCols} onChange=${setShownCols} fixed=${["name"]} />
            </${Toolbar}>
            <${Loading} loading=${loading}>
              <${Table}
                columns=${shownColumns}
                rows=${shown}
                rowKey="id"
                onRowClick=${open}
                defaultSort=${{ key: "name", dir: "asc" }}
                ariaLabel="Workloads"
                empty=${rows.length
                  ? html`<div class="stack gap-8" style="align-items:center">
                      <span>No workload matches.</span>
                      <${Button} size="sm" variant="ghost" onClick=${() => { setQuery(""); setFilter("all"); }}>Clear the filters</${Button}>
                    </div>`
                  : html`<${EmptyState}
                      bare
                      icon="layers"
                      title="No workloads"
                      action=${html`<${Button} variant="primary" icon="plus" onClick=${() => setDialog({ type: "new" })}>New workload</${Button}>`}
                    />`}
              />
            </${Loading}>
          `}
    <${NewWorkloadDialog}
      open=${dialog && dialog.type === "new"}
      workloads=${rows}
      onClose=${() => setDialog(null)}
      onImport=${() => setDialog({ type: "import" })}
    />
    <${ImportDialog}
      open=${dialog && dialog.type === "import"}
      existing=${ids}
      onClose=${() => setDialog(null)}
      onAssign=${(wid) => setDialog({ type: "assign", workload: { id: wid, name: wid, layers: 1 } })}
    />
    <${AssignDialog}
      open=${dialog && dialog.type === "assign"}
      workload=${dialog && dialog.workload}
      onClose=${() => setDialog(null)}
      onDone=${() => setDialog(null)}
    />
    <${RemoveDialog}
      open=${dialog && dialog.type === "remove"}
      kind="workload"
      id=${dialog && dialog.workload && dialog.workload.id}
      name=${dialog && dialog.workload && dialog.workload.name}
      onClose=${() => setDialog(null)}
      onDone=${() => setDialog(null)}
    />`;
}

// ------------------------------------------------------------------------------------------------ one workload
const enc = encodeURIComponent;

function layerChartRows(layers) {
  return layers.map((l, i) => ({
    key: `${i}`,
    index: i + 1,
    id: l.layer_id,
    op: l.op,
    precision: l.precision,
    repeat: l.repeat,
    macs: l.macs,
    total: l.total_macs,
    weights: l.weight_bytes,
    actIn: l.act_in_bytes,
    actOut: l.act_out_bytes,
    ai: isNum(l.arithmetic_intensity) && l.arithmetic_intensity > 0 ? l.arithmetic_intensity : null,
    notes: (l.notes || []).map(engineText).join("; "),
  }));
}

const MAX_HORIZONTAL = 36;

function macsOption(rows) {
  const horizontal = rows.length <= MAX_HORIZONTAL;
  const names = rows.map((r) => r.id);
  const values = rows.map((r) => r.total || 0);
  if (horizontal) {
    return {
      grid: { left: 4, right: 64, top: 8, bottom: 26 },
      xAxis: { type: "value", name: "MACs per inference (× repeat)", valueFormatter: fmtMacs, axisLabel: { formatter: (v) => fmtCount(v) } },
      yAxis: { type: "category", inverse: true, data: names, axisLabel: { width: 150, overflow: "truncate" } },
      series: [{ type: "bar", name: "MACs", data: values, label: { show: rows.length <= 24, position: "right", formatter: (p) => fmtCount(p.value) } }],
    };
  }
  return {
    grid: { left: 4, right: 16, top: 12, bottom: 26 },
    xAxis: { type: "category", data: names, name: "Layers in execution order (point at a bar for its name)", nameGap: 12, axisLabel: { show: false } },
    yAxis: { type: "value", name: "MACs per inference (× repeat)", valueFormatter: fmtMacs, axisLabel: { formatter: (v) => fmtCount(v) } },
    series: [{ type: "bar", name: "MACs", data: values }],
  };
}

function aiOption(rows, aligned) {
  const horizontal = rows.length <= MAX_HORIZONTAL;
  const names = rows.map((r) => r.id);
  const values = rows.map((r) => r.ai);
  if (horizontal) {
    return {
      grid: { left: aligned ? 16 : 4, right: 20, top: 8, bottom: 26 },
      xAxis: { type: "log", name: "ops per byte (log scale)", valueFormatter: fmtAI },
      yAxis: { type: "category", inverse: true, data: names, axisLabel: aligned ? { show: false } : { width: 120, overflow: "truncate" }, axisLine: { show: true } },
      series: [{ type: "scatter", name: "Arithmetic intensity", data: values, symbolSize: 9 }],
      tooltip: { trigger: "axis", axisPointer: { type: "line" } },
    };
  }
  return {
    grid: { left: 4, right: 16, top: 12, bottom: 26 },
    xAxis: { type: "category", data: names, name: "Layers in execution order", nameGap: 12, axisLabel: { show: false } },
    yAxis: { type: "log", name: "ops per byte (log scale)", valueFormatter: fmtAI },
    series: [{ type: "scatter", name: "Arithmetic intensity", data: values, symbolSize: 8 }],
    tooltip: { trigger: "axis", axisPointer: { type: "line" } },
  };
}

const layerColumns = [
  { key: "index", label: "#", align: "right", sortable: true, width: 48, render: (r) => html`<span class="muted">${r.index}</span>` },
  { key: "id", label: "Layer", sortable: true, render: (r) => html`<span class="mono dd-layer-id" data-tip=${r.id}>${r.id}</span>` },
  { key: "op", label: "Operation", sortable: true, nowrap: true },
  { key: "precision", label: "Precision", sortable: true },
  { key: "repeat", label: "Repeat", align: "right", sortable: true, render: (r) => (r.repeat > 1 ? `× ${fmtInt(r.repeat)}` : "1") },
  { key: "total", label: "MACs", title: "Multiply-accumulates of the layer times its repeat count", align: "right", sortable: true, render: (r) => fmtCount(r.total) },
  { key: "weights", label: "Weights", align: "right", sortable: true, render: (r) => fmtBytes(r.weights) },
  { key: "actIn", label: "Input", title: "Activations read", align: "right", sortable: true, render: (r) => fmtBytes(r.actIn) },
  { key: "actOut", label: "Output", title: "Activations written", align: "right", sortable: true, render: (r) => fmtBytes(r.actOut) },
  { key: "ai", label: "Ops/B", title: "Arithmetic intensity: operations per byte moved", align: "right", sortable: true, render: (r) => (r.ai ? fmtNum(r.ai) : null) },
  { key: "notes", label: "Notes", truncate: true, render: (r) => (r.notes ? html`<span class="muted" data-tip=${r.notes}>${r.notes}</span>` : null) },
];

function itemRate(i) {
  if (!isNum(i.rate)) return null;
  const unit = i.rate_unit && i.rate_unit !== "1/s" ? ` ${i.rate_unit}` : "/s";
  if (isNum(i.rate_per_channel) && isNum(i.channels)) {
    return `${fmtNum(i.rate_per_channel)}${unit} × ${fmtInt(i.channels)} channels = ${fmtNum(i.rate)}${unit}`;
  }
  return `${fmtNum(i.rate)}${unit}`;
}

const itemColumns = [
  { key: "item_id", label: "Item", sortable: true, render: (i) => html`<span class="mono">${i.item_id}</span>` },
  { key: "type", label: "Type", sortable: true, nowrap: true, render: (i) => String(i.type || "").replace(/_/g, " ") },
  { key: "rate", label: "Rate", align: "right", sortable: true, render: itemRate },
  { key: "macs_per_second", label: "MAC/s", align: "right", sortable: true, render: (i) => (isNum(i.macs_per_second) ? fmtCount(i.macs_per_second) : null) },
  { key: "bytes_per_second", label: "Traffic", align: "right", sortable: true, render: (i) => (isNum(i.bytes_per_second) ? `${fmtBytes(i.bytes_per_second)}/s` : null) },
  { key: "deadline_ms", label: "Deadline", align: "right", sortable: true, render: (i) => (isNum(i.deadline_ms) ? `${fmtNum(i.deadline_ms)} ms` : null) },
  { key: "notes", label: "Notes", truncate: true, render: (i) => ((i.notes || []).length ? html`<span class="muted">${i.notes.map(engineText).join("; ")}</span>` : null) },
];

function UseCasesSection({ id, name, ucs, onAssign, scope }) {
  const write = useWrite();
  const [busy, setBusy] = useState(null);
  const rows = ucs.list
    .map((u) => {
      const entry = (u.workloads || []).find((w) => w.ref === id);
      return entry ? { id: u.id, name: u.name, role: entry.role, owner: u.owner_label || u.owner } : null;
    })
    .filter(Boolean);
  const unassign = async (r) => {
    const ok = await confirm({
      title: "Take it out of this use case?",
      message: `“${name}” is no longer part of ${r.name} in this study. The base data does not change.`,
      confirmLabel: "Unassign",
      danger: true,
    });
    if (!ok) return;
    setBusy(r.id);
    try {
      const res = await write("/unassign", { uc: r.id, workload: id }, { reason: WHY.assign });
      if (res !== null) toast.success(`Unassigned from ${r.name}.`);
    } catch (err) {
      toast.error(errorText(err), { title: "It could not be unassigned" });
    } finally {
      setBusy(null);
    }
  };
  return html`<${Section} title="Use cases">
    <${Table}
      columns=${[
        { key: "name", label: "Use case", render: (r) => html`<a class="dd-uc-name" href=${LIB.usecase(r.id)}>${r.name}</a>` },
        { key: "role", label: "Role", render: (r) => html`<${Badge} variant=${r.role === "primary" ? "outline" : "subtle"} size="sm">${r.role === "primary" ? "Primary" : "Optional"}</${Badge}>` },
        { key: "owner", label: "Owner", muted: true },
        {
          key: "actions",
          label: "",
          align: "right",
          render: (r) => html`<${Button} size="sm" variant="ghost" icon="unlink" loading=${busy === r.id} disabled=${scope.isBase} title=${scope.isBase ? "Open a study to change assignments" : undefined} onClick=${() => unassign(r)}>Unassign</${Button}>`,
        },
      ]}
      rows=${rows}
      rowKey="id"
      loading=${ucs.loading && !ucs.list.length}
      empty=${html`<div class="stack gap-8" style="align-items:center">
        <span>Not assigned yet</span>
        <${Button} size="sm" icon="target" onClick=${onAssign}>Assign</${Button}>
      </div>`}
      ariaLabel="Use cases using this workload"
    />
  </${Section}>`;
}

function WorkloadPage({ id }) {
  const scope = useScope();
  const [gone, setGone] = useState(false); // removed here: do not read it again before leaving the page
  const { data, error, loading, reload } = useAirData(`/api/workloads/${enc(id)}`, { enabled: !gone });

  if (error && !data) {
    const missing = error.status === 404;
    return html`<${PageHeader} title=${missing ? "Workload not found" : "Workload"} breadcrumb=${[{ label: "Workloads", href: LIB.workloads() }, { label: id }]} />
      ${missing
        ? html`<${EmptyState}
            icon="layers"
            title="This workload is not in this data scope"
            description=${scope.isBase ? "It may exist in a study's own data. Choose that study's data, or go back to the list." : "It may have been removed or hidden in this study, or it exists only in another study."}
            action=${html`<${Button} href=${LIB.workloads()} icon="arrow-left">All workloads</${Button}>`}
          />`
        : html`<${ErrorPanel} title="The workload could not be loaded" error=${error} onRetry=${reload} />`}`;
  }
  if (!data) return html`<${Loading} label="Loading the workload…" />`;
  return html`<${WorkloadView} data=${data} loading=${loading} scope=${scope} onGone=${() => setGone(true)} />`;
}

function WorkloadView({ data, loading, scope, onGone }) {
  const ucs = useUseCases();
  const velo = useVeloModels();
  const [dialog, setDialog] = useState(null);
  const [layerCols, setLayerCols] = useShownColumns("workload-layers", ["op", "total", "weights", "ai"]);
  const [itemCols, setItemCols] = useShownColumns("workload-items", ["type", "rate", "macs_per_second", "bytes_per_second", "deadline_ms"]);
  const guard = useGuard();
  const { workload: w, characterisation: c, origin } = data;
  const t = (c && c.totals) || {};
  const layers = (c && c.layers) || [];
  const items = (c && c.work_items) || [];
  const rows = useMemo(() => layerChartRows(layers), [data]);
  const macsOpt = useMemo(() => macsOption(rows), [rows]);
  const sideBySide = useMediaQuery("(min-width: 1100px)");
  const aiOpt = useMemo(() => aiOption(rows, sideBySide), [rows, sideBySide]);
  const fromVelo = veloArchOrigin(w) || !!velo.byWorkload(w.id);
  const model = velo.byWorkload(w.id);
  const name = w.name || w.id;

  const menu = [
    { label: "Save as a copy", icon: icon("copy"), onClick: () => guard(WHY.workload, () => navigate(LIB.newWorkload(w.id))) },
    { label: "Download as JSON", icon: icon("download"), onClick: () => downloadBlob(w, `${w.id}.json`) },
    { divider: true },
    {
      label: origin === "user" ? "Remove…" : "Hide in this study…",
      icon: icon(origin === "user" ? "trash-2" : "eye-off"),
      danger: true,
      onClick: () => guard(WHY.remove, () => setDialog("remove")),
    },
  ];
  const [macsValue, macsUnit] = siParts(t.macs, "MAC");
  const [opsValue, opsUnit] = siParts(t.ops, "OP");
  const actBytes = (t.act_in_bytes || 0) + (t.act_out_bytes || 0);
  const rateValue = w.rate && isNum(w.rate.value) ? fmtNum(w.rate.value) : DASH;
  const deadlineValue = w.deadline && isNum(w.deadline.value) ? fmtNum(w.deadline.value) : DASH;

  const description = engineText(w.description);
  const more = [
    ["Id", html`<span class="mono">${w.id}</span>`],
    description ? ["Description", description] : null,
    ["Source", w.provenance && w.provenance.source
      ? html`<span class="row gap-6"><${ProvBadge} q=${w.provenance} />${sourceWord[w.provenance.source] || w.provenance.source}</span>`
      : null],
    c && c.trust ? ["Trust", html`<${TrustChip} trust=${c.trust} />`] : null,
    layers.length ? ["Operations", isNum(t.ops) ? `${opsValue} ${opsUnit}` : null] : null,
    layers.length ? ["Arithmetic intensity", isNum(t.arithmetic_intensity) ? fmtAI(t.arithmetic_intensity) : null] : null,
    layers.length && actBytes ? ["Activations", fmtBytes(actBytes)] : null,
    layers.length ? ["MAC rate", isNum(t.macs_per_second) ? fmtMacRate(t.macs_per_second) : null] : null,
    isNum(c && c.batch) ? ["Batch", fmtInt(c.batch)] : null,
    ["Deadline", deadlineValue !== DASH ? `${deadlineValue} ms` : "None given"],
    items.length && layers.length ? ["Work items", fmtInt(items.length)] : null,
    !layers.length && isNum(t.work_item_bytes_per_second) ? ["Traffic", `${fmtBytes(t.work_item_bytes_per_second)}/s`] : null,
  ];

  return html`<${PageHeader}
      title=${name}
      breadcrumb=${[{ label: "Workloads", href: LIB.workloads() }, { label: name }]}
      meta=${html`
        ${fromVelo ? html`<${FromVeloBadge} />` : null}
        <${OriginBadge} origin=${origin} />
        <${ScopeNote} scope=${scope} />
      `}
      actions=${html`
        ${fromVelo ? html`<${Button} variant="ghost" icon="boxes" href=${model ? LIB.model(model.id) : LIB.models()}>Open model</${Button}>` : null}
        <${Button} variant="primary" icon="target" onClick=${() => setDialog("assign")}>Assign</${Button}>
        <${Button} icon="pencil" onClick=${() => guard(WHY.workload, () => navigate(LIB.editWorkload(w.id)))}>${origin === "user" ? "Edit" : "Adjust"}</${Button}>
        <${Menu} items=${menu} label="More actions" variant="secondary" size="md" />
      `}
    />
    <${Loading} loading=${loading}>
      ${layers.length
        ? html`<div class="stat-grid dd-stats-4">
            <${Stat} label="MACs / inference" value=${macsValue} unit=${macsUnit} title=${isNum(t.macs) ? `${fmtInt(t.macs)} MACs` : undefined} />
            <${Stat} label="Weights" value=${fmtBytes(t.weight_bytes)} />
            <${Stat} label="Rate" value=${rateValue} unit=${rateValue !== DASH ? "/s" : ""} title=${w.rate ? sourceWord[w.rate.source] || undefined : "Given by each use case"} />
            <${Stat} label="Layers" value=${fmtInt(layers.length)} />
          </div>`
        : html`<div class="stat-grid dd-stats-4">
            <${Stat} label="Work items" value=${fmtInt(items.length)} />
            <${Stat} label="Rate" value=${rateValue} unit=${rateValue !== DASH ? "/s" : ""} title=${w.rate ? sourceWord[w.rate.source] || undefined : "Per work item"} />
            <${Stat} label="Deadline" value=${deadlineValue} unit=${deadlineValue !== DASH ? "ms" : ""} />
            <${Stat} label="Compute load" value=${isNum(t.work_item_macs_per_second) && t.work_item_macs_per_second ? fmtMacRate(t.work_item_macs_per_second) : DASH} />
          </div>`}

      <${UseCasesSection} id=${w.id} name=${name} ucs=${ucs} scope=${scope} onAssign=${() => setDialog("assign")} />

      ${rows.length
        ? html`<${Section} title="Per layer">
            <div class="dd-chart-pair">
              <${Card} title="MACs per layer">
                <${Chart}
                  option=${macsOpt}
                  height=${rows.length <= MAX_HORIZONTAL ? Math.max(200, rows.length * 24 + 48) : 340}
                  ariaLabel=${`MACs per layer of ${name}`}
                  table=${{
                    columns: [
                      { key: "index", label: "#", align: "right" },
                      { key: "id", label: "Layer", render: (r) => html`<span class="mono">${r.id}</span>` },
                      { key: "total", label: "MACs", align: "right", render: (r) => fmtInt(r.total) },
                    ],
                    rows,
                    rowKey: "key",
                  }}
                />
              </${Card}>
              <${Card} title="Arithmetic intensity">
                <${Chart}
                  option=${aiOpt}
                  height=${rows.length <= MAX_HORIZONTAL ? Math.max(200, rows.length * 24 + 48) : 340}
                  ariaLabel=${`Arithmetic intensity per layer of ${name}`}
                  table=${{
                    columns: [
                      { key: "index", label: "#", align: "right" },
                      { key: "id", label: "Layer", render: (r) => html`<span class="mono">${r.id}</span>` },
                      { key: "ai", label: "Ops/B", align: "right", render: (r) => (r.ai ? fmtNum(r.ai) : null) },
                    ],
                    rows,
                    rowKey: "key",
                  }}
                />
              </${Card}>
            </div>
          </${Section}>`
        : null}

      <div class="dd-more mt-24">
        <${Details} summary="About this workload">
          <${KeyValue} dense items=${more} />
        </${Details}>
        ${rows.length
          ? html`<${Details} summary="Layers" meta=${plural(rows.length, "layer")}>
              <div class="row gap-8 mb-8"><span class="spacer"></span><${ColumnsMenu} columns=${layerColumns} shown=${layerCols} onChange=${setLayerCols} fixed=${["index", "id"]} /></div>
              <${Table}
                columns=${visibleColumns(layerColumns, layerCols, ["index", "id"])}
                rows=${rows}
                rowKey="key"
                dense
                stickyHeader
                maxHeight=${rows.length > 14 ? 560 : undefined}
                ariaLabel=${`Layers of ${name}`}
              />
            </${Details}>`
          : null}
        ${items.length
          ? html`<${Details} summary="Work items" meta=${plural(items.length, "item")} open=${!rows.length}>
              <div class="row gap-8 mb-8"><span class="spacer"></span><${ColumnsMenu} columns=${itemColumns} shown=${itemCols} onChange=${setItemCols} fixed=${["item_id"]} /></div>
              <${Table} columns=${visibleColumns(itemColumns, itemCols, ["item_id"])} rows=${items} rowKey="item_id" ariaLabel=${`Work items of ${name}`} />
            </${Details}>`
          : null}
      </div>

      ${!rows.length && !items.length
        ? html`<${EmptyState} class="mt-24" icon="layers" title="Nothing to characterise" />`
        : null}
    </${Loading}>

    <${AssignDialog}
      open=${dialog === "assign"}
      workload=${{ id: w.id, name, rate: w.rate, layers: layers.length }}
      onClose=${() => setDialog(null)}
      onDone=${() => setDialog(null)}
    />
    <${RemoveDialog}
      open=${dialog === "remove"}
      kind="workload"
      id=${w.id}
      name=${name}
      onClose=${() => setDialog(null)}
      onDone=${() => {
        onGone();
        setDialog(null);
        navigate(LIB.workloads());
      }}
    />`;
}

