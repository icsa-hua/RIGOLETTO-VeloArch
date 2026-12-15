// Component gallery (#/dev/ui, not in the navigation): every component, state and chart type of the design system
// in the current theme, for visual QA. All data on this page is made up for the samples.
import { html, useMemo, useState } from "../lib/preact.js";
import { ApiError } from "../lib/api.js";
import { fmtBytes, fmtFlops, fmtInt, fmtIntensity, fmtNum, fmtPct, fmtShape, fmtSI } from "../lib/format.js";
import { useApp, useScenario } from "../lib/store.js";
import { StepFooter, StepStrip } from "../lib/study.js";
import { JobProgress, normalizeJob } from "../lib/jobs.js";
import { Chart, chartTheme, heatStyle, rooflinePoints } from "../lib/charts.js";
import {
  AirDiagram,
  HashText,
  OriginBadge,
  PointName,
  ProvBadge,
  ProvLegend,
  Quantity,
  SOURCES,
  TrustChip,
  plain,
} from "../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  Code,
  ConfirmDialog,
  CopyButton,
  Dialog,
  Drawer,
  EmptyState,
  ErrorPanel,
  Field,
  FileDrop,
  Icon,
  IconButton,
  Input,
  KeyValue,
  Loading,
  Menu,
  NumberInput,
  PageHeader,
  Pager,
  Progress,
  RadioGroup,
  RelTime,
  SafeHtml,
  SearchInput,
  Section,
  Segmented,
  Select,
  Spinner,
  Stat,
  Stepper,
  Table,
  Tabs,
  Textarea,
  Toggle,
  Tooltip,
  confirm,
  icon,
  toast,
} from "../lib/components.js";

const SECTIONS = [
  ["foundations", "Foundations"],
  ["buttons", "Buttons"],
  ["forms", "Forms"],
  ["navigation", "Navigation"],
  ["content", "Content"],
  ["feedback", "Feedback"],
  ["overlays", "Overlays"],
  ["tables", "Tables"],
  ["charts", "Charts"],
  ["study", "Study"],
  ["airchitec", "Exploration helpers"],
];

const TOKENS = ["--bg", "--bg-subtle", "--bg-muted", "--bg-active", "--border", "--border-strong", "--text", "--text-2", "--text-3", "--text-4", "--danger", "--danger-bg"];
const ICONS = [
  icon("layout-dashboard"), icon("boxes"), icon("cpu"), icon("chart-spline"), icon("send"), icon("target"), icon("chart-scatter"),
  icon("grid-3x3"), icon("library"), icon("file-text"), icon("book-open"), icon("settings"), icon("upload"), icon("download"),
  icon("plus"), icon("trash-2"), icon("pencil"), icon("copy"), icon("search"), icon("triangle-alert"), icon("circle-check"),
  icon("info"), icon("circle-x"), icon("layers"),
];

const Label = ({ children }) => html`<div class="gallery-label">${children}</div>`;
const Block = ({ label, children }) => html`<div class="gallery-block">${label ? html`<${Label}>${label}</${Label}>` : null}${children}</div>`;

function scrollTo(id) {
  const el = document.getElementById(`gallery-${id}`);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ------------------------------------------------------------------------------------------------ sample data
const HARDWARE = [
  { id: "VPU", name: "VPU", peak: 2 * 256 * 1e9, bw: 50e9 },
  { id: "NPU", name: "NPU", peak: 2 * 1024 * 1e9, bw: 100e9 },
  { id: "GTX1060", name: "GTX 1060", peak: 2 * 1280 * 1.708e9, bw: 192e9 },
];
const MODELS = [
  { id: "m_1", name: "ResNet-18", task: "classification", shape: [1, 3, 224, 224], ops: 3.628e9, bytes: 57.26e6, params: 11689512, precision: "fp32", partial: false, created: Date.now() - 3 * 60e3 },
  { id: "m_2", name: "SimpleUNet", task: "segmentation", shape: [1, 3, 256, 256], ops: 18.52e9, bytes: 301.4e6, params: 7763041, precision: "fp32", partial: false, created: Date.now() - 5 * 3600e3 },
  { id: "m_3", name: "SimpleDet", task: "object_detection", shape: [1, 3, 320, 320], ops: 2.11e9, bytes: 168.9e6, params: 1204550, precision: "fp16", partial: true, created: Date.now() - 2 * 86400e3 },
  { id: "m_4", name: "Text encoder (hand-made)", task: "other", shape: null, ops: 0.84e9, bytes: 6.1e6, params: null, precision: null, partial: false, created: Date.now() - 9 * 86400e3 },
];
const latencyMs = (m, hw) => Math.max(m.ops / hw.peak, m.bytes / hw.bw) * 1e3;

function lineChart() {
  const batches = [1, 2, 4, 8, 16, 32];
  const rows = batches.map((b) => {
    const r = { batch: b };
    HARDWARE.forEach((hw) => {
      r[hw.id] = latencyMs({ ops: 3.628e9 * b, bytes: 46.8e6 + 10.4e6 * b }, hw);
    });
    return r;
  });
  const option = {
    xAxis: { type: "category", name: "Batch size", nameLocation: "middle", nameGap: 30, data: batches.map(String) },
    yAxis: { type: "log", name: "Latency (ms, log scale)", valueFormatter: (v) => `${fmtNum(v)} ms` },
    series: HARDWARE.map((hw) => ({ type: "line", name: hw.name, data: rows.map((r) => r[hw.id]) })),
  };
  const table = {
    columns: [{ key: "batch", label: "Batch", align: "right" }, ...HARDWARE.map((hw) => ({ key: hw.id, label: `${hw.name} (ms)`, align: "right", render: (r) => fmtNum(r[hw.id]) }))],
    rows,
  };
  return { option, table };
}

function groupedBarChart() {
  const models = MODELS.slice(0, 3);
  const option = {
    xAxis: { type: "category", data: models.map((m) => m.name) },
    yAxis: { type: "value", name: "Latency (ms)", valueFormatter: (v) => `${fmtNum(v)} ms` },
    series: HARDWARE.map((hw) => ({ type: "bar", name: hw.name, data: models.map((m) => latencyMs(m, hw)) })),
  };
  const table = {
    columns: [{ key: "name", label: "Model" }, ...HARDWARE.map((hw) => ({ key: hw.id, label: `${hw.name} (ms)`, align: "right", render: (m) => fmtNum(latencyMs(m, hw)) }))],
    rows: models,
  };
  return { option, table };
}

function horizontalBarChart() {
  const types = [
    { type: "Conv2d", ops: 14.2e9 },
    { type: "ConvTranspose2d", ops: 3.1e9 },
    { type: "Linear", ops: 0.42e9 },
    { type: "Conv1d", ops: 0.08e9 },
  ];
  const ordered = [...types].reverse();
  const option = {
    grid: { right: 72 },
    xAxis: { type: "value", valueFormatter: fmtFlops },
    yAxis: { type: "category", data: ordered.map((t) => t.type) },
    series: [{ type: "bar", name: "FLOPs", data: ordered.map((t) => t.ops), label: { show: true, position: "right", formatter: (p) => fmtFlops(p.value) } }],
  };
  const table = {
    columns: [{ key: "type", label: "Layer type" }, { key: "ops", label: "FLOPs", align: "right", render: (r) => fmtFlops(r.ops) }],
    rows: types,
    rowKey: "type",
  };
  return { option, table };
}

function rooflineChart() {
  const workloads = [
    { name: "ResNet-18", ai: 63.4 },
    { name: "SimpleDet", ai: 12.5 },
    { name: "Classifier", ai: 140 },
  ];
  const xMin = 0.5;
  const xMax = 2000;
  const option = (t) => ({
    grid: { right: 84 },
    xAxis: { type: "log", name: "Arithmetic intensity (FLOP/B)", nameLocation: "middle", nameGap: 30, min: xMin, max: xMax, valueFormatter: fmtIntensity },
    yAxis: { type: "log", name: "Performance (FLOP/s)", min: 1e10, valueFormatter: (v) => fmtSI(v, "FLOP/s") },
    legend: { data: [...HARDWARE.map((h) => h.name), ...workloads.map((w) => w.name)] },
    series: [
      ...HARDWARE.map((hw, i) => ({
        type: "line",
        name: hw.name,
        identity: i,
        showSymbol: false,
        data: rooflinePoints(hw.peak, hw.bw, xMin, xMax),
        endLabel: { show: true, formatter: hw.name, distance: 6 },
        tooltip: { show: false },
        z: 1,
      })),
      ...workloads.map((w, wi) => ({
        type: "scatter",
        name: w.name,
        symbol: t.symbols[wi + 1],
        symbolSize: 11,
        itemStyle: { color: t.text, borderColor: t.bg, borderWidth: 2 },
        data: HARDWARE.map((hw, hi) => ({
          name: `${w.name} on ${hw.name}`,
          value: [w.ai, Math.min(hw.peak, w.ai * hw.bw)],
          itemStyle: { color: t.steps[hi] },
        })),
        z: 3,
      })),
    ],
  });
  const rows = workloads.flatMap((w) => HARDWARE.map((hw) => ({ key: `${w.name}-${hw.id}`, workload: w.name, hardware: hw.name, ai: w.ai, perf: Math.min(hw.peak, w.ai * hw.bw), bound: w.ai * hw.bw < hw.peak ? "memory" : "compute" })));
  const table = {
    columns: [
      { key: "workload", label: "Model" },
      { key: "hardware", label: "Hardware" },
      { key: "ai", label: "Intensity", align: "right", render: (r) => fmtIntensity(r.ai) },
      { key: "perf", label: "Attainable", align: "right", render: (r) => fmtSI(r.perf, "FLOP/s") },
      { key: "bound", label: "Bound by" },
    ],
    rows,
    rowKey: "key",
  };
  return { option, table };
}

const FIT = {
  archs: ["Arch 1", "Arch 2", "Arch 3", "Arch 4", "Arch 5"],
  rows: [
    { uc: "Use case A", v: [0.92, 0.71, 0.44, 0.18, 0.63] },
    { uc: "Use case B", v: [0.55, 0.88, 0.67, 0.31, 0.12] },
    { uc: "Use case C", v: [0.08, 0.36, 0.95, 0.74, 0.49] },
    { uc: "Use case D", v: [0.61, 0.27, 0.52, 0.83, 0.97] },
  ],
};

const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="150" viewBox="0 0 560 150" font-family="sans-serif" font-size="12">
<rect x="1" y="1" width="558" height="148" fill="#ffffff" stroke="#888888"/>
<rect x="20" y="40" width="130" height="70" fill="#dde8f5" stroke="#2c5d8f"/><text x="85" y="80" text-anchor="middle">Host core</text>
<rect x="215" y="40" width="130" height="70" fill="#fbe3cf" stroke="#b5651d"/><text x="280" y="80" text-anchor="middle">AI accelerator</text>
<rect x="410" y="40" width="130" height="70" fill="#e1f1e1" stroke="#3a7d3a"/><text x="475" y="80" text-anchor="middle">Memory</text>
<path d="M150 75h65M345 75h65" stroke="#333333" stroke-width="2"/></svg>`;

const SAMPLE_HTML = `<h2>Sample report</h2><p>A <strong>sanitised</strong> report with a <a href="https://example.org">link</a>,
<a href="javascript:alert(1)">a script link</a> and an <em>image</em> that is dropped: <img src="x" onerror="alert(1)">.</p>
<script>alert("never runs")</script><ul><li>First point</li><li>Second point with <code>inline code</code></li></ul>
<table><thead><tr><th>Use case</th><th align="right">Fit</th></tr></thead><tbody><tr><td>Use case A</td><td align="right">0.92</td></tr>
<tr><td onclick="alert(1)">Use case B</td><td align="right">0.55</td></tr></tbody></table><blockquote>A quoted note.</blockquote>`;

const PLAIN_SAMPLES = [
  "Clock taken from the vendor brief (D-417; the datasheet value), rounded; ASSUMPTIONS A-312",
  "Energy per access as in MODELS M8.5.",
  "Area read from I3 for the reference block (see C-88).",
  "A Cortex-M4 host keeps its own name.",
];

// ------------------------------------------------------------------------------------------------ sections
function Foundations() {
  return html`<div class="stack gap-24">
    <${Block} label="Colour tokens">
      <div class="gallery-swatches">
        ${TOKENS.map((t) => html`<div class="swatch" key=${t}><span class="swatch-chip" style=${`background:var(${t})`}></span><code>${t}</code></div>`)}
      </div>
    </${Block}>
    <${Block} label="Chart grey steps (series 1–4)">
      <div class="gallery-swatches">
        ${[1, 2, 3, 4].map((i) => html`<div class="swatch" key=${i}><span class="swatch-chip" style=${`background:var(--chart-${i})`}></span><code>--chart-${i}</code></div>`)}
      </div>
    </${Block}>
    <${Block} label="Typography">
      <div class="stack gap-8">
        <h1>Page title · 22/600</h1>
        <h2>Section title · 17/600</h2>
        <h3>Card title · 14/600</h3>
        <p>Body text 14/1.5. VeloArch analyses PyTorch models on accelerator hardware and recommends an architecture for them.</p>
        <p class="muted">Secondary text in --text-3, used for descriptions and hints.</p>
        <p class="small muted">Small text 12 px for captions and meta data.</p>
        <p><span class="mono">mono: wl_va_resnet18_1x3x224x224</span> · <span class="num">tabular 1,234,567.89</span></p>
      </div>
    </${Block}>
    <${Block} label="Icons (Lucide, 1.75 stroke)">
      <div class="row row-wrap gap-16">
        ${ICONS.map((name) => html`<${Tooltip} key=${name} text=${name}><${Icon} name=${name} size=${20} /></${Tooltip}>`)}
      </div>
    </${Block}>
  </div>`;
}

function Buttons() {
  const variants = ["primary", "secondary", "ghost", "danger"];
  return html`<div class="stack gap-24">
    <${Block} label="Variants: default · hover · focus · disabled · loading">
      <div class="stack gap-12">
        ${variants.map(
          (v) => html`<div class="row row-wrap gap-8" key=${v}>
            <${Button} variant=${v} icon=${v === "danger" ? "trash-2" : "plus"}>${v[0].toUpperCase() + v.slice(1)}</${Button}>
            <${Button} variant=${v} class="is-hover">Hover</${Button}>
            <${Button} variant=${v} class="is-focus">Focus</${Button}>
            <${Button} variant=${v} disabled>Disabled</${Button}>
            <${Button} variant=${v} loading>Saving</${Button}>
          </div>`,
        )}
      </div>
    </${Block}>
    <${Block} label="Sizes, icons, icon buttons, menu">
      <div class="row row-wrap gap-8">
        <${Button} size="sm" variant="primary" icon="upload">Small</${Button}>
        <${Button} size="sm" iconRight="chevron-down">Options</${Button}>
        <${Button} icon="download">Download</${Button}>
        <${Button} variant="ghost" iconRight="arrow-right">Continue</${Button}>
        <${Button} variant="danger-ghost" icon="trash-2">Delete</${Button}>
        <${IconButton} icon="pencil" label="Rename" />
        <${IconButton} icon="copy" label="Copy" variant="secondary" />
        <${IconButton} icon="refresh-cw" label="Reload" size="sm" />
        <${Menu}
          items=${[
            { label: "Open", icon: "external-link", onClick: () => toast("Open") },
            { label: "Rename", icon: "pencil", onClick: () => toast("Rename") },
            { label: "Not now", icon: "ban", disabled: true },
            { divider: true },
            { label: "Delete", icon: "trash-2", danger: true, onClick: () => toast("Delete", { kind: "warning" }) },
          ]}
        />
        <${Button} variant="secondary" href="#/settings" icon="settings">A link styled as a button</${Button}>
      </div>
    </${Block}>
  </div>`;
}

function Forms() {
  const [text, setText] = useState("ResNet-18");
  const [shape, setShape] = useState("1,3,224,224");
  const [freq, setFreq] = useState(1.708);
  const [units, setUnits] = useState(null);
  const [task, setTask] = useState("classification");
  const [notes, setNotes] = useState("");
  const [checks, setChecks] = useState({ a: true, b: false });
  const [toggle, setToggle] = useState(true);
  const [radio, setRadio] = useState("full");
  const [seg, setSeg] = useState("upload");
  const [query, setQuery] = useState("");
  const [file, setFile] = useState(null);
  return html`<div class="grid-2 gap-24">
    <div class="form-stack">
      <${Field} label="Model name" required hint="Shown in tables and reports.">
        <${Input} value=${text} onChange=${setText} />
      </${Field}>
      <${Field} label="Input shape" error=${/^\d+(,\d+){1,4}$/.test(shape) ? null : "Use 2 to 5 whole numbers, for example 1,3,224,224."}>
        <${Input} value=${shape} onChange=${setShape} mono />
      </${Field}>
      <${Field} label="Focused input (static sample)"><${Input} value="focus ring" class="is-focus" onChange=${() => {}} /></${Field}>
      <${Field} label="Disabled input"><${Input} value="read-only value" disabled /></${Field}>
      <div class="form-grid">
        <${Field} label="Clock" hint="Number input with a unit."><${NumberInput} value=${freq} onChange=${setFreq} unit="GHz" step=${0.1} min=${0} /></${Field}>
        <${Field} label="MAC units" hint="Empty stays empty (null)."><${NumberInput} value=${units} onChange=${setUnits} integer min=${1} placeholder="e.g. 1024" /></${Field}>
      </div>
      <${Field} label="Task type">
        <${Select}
          value=${task}
          onChange=${setTask}
          options=${[
            { value: "classification", label: "Classification" },
            { value: "segmentation", label: "Segmentation" },
            { value: "object_detection", label: "Object detection" },
            { value: "other", label: "Other", disabled: true },
          ]}
        />
      </${Field}>
      <${Field} label="Grouped select" hint="Option groups.">
        <${Select}
          value="NPU"
          options=${[
            { label: "Presets", options: [{ value: "VPU", label: "VPU" }, { value: "NPU", label: "NPU" }] },
            { label: "Custom", options: [{ value: "c1", label: "Edge NPU 2 TOPS" }] },
          ]}
        />
      </${Field}>
      <${Field} label="Notes"><${Textarea} value=${notes} onChange=${setNotes} placeholder="Optional notes" /></${Field}>
      <${Field} label="Search"><${SearchInput} value=${query} onChange=${setQuery} placeholder="Search models" /></${Field}>
    </div>
    <div class="form-stack">
      <${Block} label="Checkbox · indeterminate · disabled">
        <div class="stack gap-10">
          <${Checkbox} checked=${checks.a} onChange=${(v) => setChecks({ ...checks, a: v })} label="Include presets" description="The four preset architectures." />
          <${Checkbox} checked=${checks.b} onChange=${(v) => setChecks({ ...checks, b: v })} label="Include custom architectures" />
          <${Checkbox} indeterminate label="Some selected" onChange=${() => {}} />
          <${Checkbox} checked disabled label="Disabled and checked" />
        </div>
      </${Block}>
      <${Block} label="Toggle">
        <div class="stack gap-10">
          <${Toggle} checked=${toggle} onChange=${setToggle} label="Show partial analyses" description="Models whose forward pass failed." />
          <${Toggle} checked=${false} disabled label="Disabled toggle" />
        </div>
      </${Block}>
      <${Field} label="Radio group">
        <${RadioGroup}
          value=${radio}
          onChange=${setRadio}
          options=${[
            { value: "full", label: "Full", description: "The complete design space." },
            { value: "test", label: "Quick", description: "A reduced design space." },
            { value: "off", label: "Unavailable", disabled: true },
          ]}
        />
      </${Field}>
      <${Field} label="Radio cards">
        <${RadioGroup} cards value=${radio} onChange=${setRadio} options=${[{ value: "full", label: "Full", description: "Complete results." }, { value: "test", label: "Quick", description: "Indicative results." }]} />
      </${Field}>
      <${Field} label="Segmented">
        <${Segmented}
          value=${seg}
          onChange=${setSeg}
          options=${[{ value: "upload", label: "Upload", icon: "upload" }, { value: "sample", label: "Sample", icon: "boxes" }, { value: "manual", label: "Manual", icon: "pencil" }]}
        />
      </${Field}>
      <${Segmented} size="sm" value="ms" onChange=${() => {}} options=${["µs", "ms", "s"]} ariaLabel="Unit" />
      <${Field} label="Inline field" inline><${Toggle} checked=${toggle} onChange=${setToggle} /></${Field}>
      <${Field} label="Model weights" hint="PyTorch .pt or .pth, up to 1 GB.">
        <${FileDrop} accept=".pt,.pth" file=${file} onFile=${setFile} />
      </${Field}>
      <${FileDrop} accept=".py" file=${{ name: "simple_unet.py", size: 4180 }} onFile=${() => {}} />
    </div>
  </div>`;
}

function Navigation() {
  const [tab, setTab] = useState("roofline");
  const [sub, setSub] = useState("pareto");
  const [page, setPage] = useState(3);
  return html`<div class="stack gap-24">
    <${Block} label="Tabs (underline, arrow keys)">
      <${Tabs}
        value=${tab}
        onChange=${setTab}
        tabs=${[
          { id: "roofline", label: "Roofline", icon: "chart-spline" },
          { id: "compare", label: "Compare", count: 12 },
          { id: "table", label: "Table", count: 48 },
          { id: "export", label: "Export", disabled: true },
        ]}
      />
    </${Block}>
    <${Block} label="Sub-tabs (pill)">
      <${Tabs} variant="pill" value=${sub} onChange=${setSub} tabs=${[{ id: "pareto", label: "Pareto" }, { id: "points", label: "All points" }, { id: "compare", label: "Compare" }]} />
    </${Block}>
    <${Block} label="Stepper">
      <${Stepper} steps=${["Export", "Validate", "Import", "Assign"]} current=${2} onStep=${(i) => toast(`Step ${i + 1}`)} />
    </${Block}>
    <${Block} label="Page header with breadcrumb">
      <div class="card" style="padding:20px">
        <${PageHeader}
          class="gallery-header"
          documentTitle=${false}
          title="ResNet-18"
          description="Classification · 1×3×224×224 · analysed 3 min ago"
          breadcrumb=${[{ label: "Models", href: "#/dev/ui" }, { label: "ResNet-18" }]}
          actions=${html`<${Button} icon="chart-spline">Compare on hardware</${Button}><${Button} variant="primary" icon="flask-conical">Start a study</${Button}>`}
        />
      </div>
    </${Block}>
    <${Block} label="Pager">
      <${Pager} page=${page} pageSize=${100} total=${2311} onPage=${setPage} />
    </${Block}>
  </div>`;
}

function Content() {
  return html`<div class="stack gap-24">
    <div class="stat-grid">
      <${Stat} label="FLOPs" value="3.63" unit="GFLOP" icon="cpu" hint="Per inference, all counted layers" />
      <${Stat} label="Memory traffic" value="57.3" unit="MB" icon="layers" hint="Input, weights and outputs" />
      <${Stat} label="Arithmetic intensity" value="63.4" unit="FLOP/B" hint="Above the VPU ridge point (10.2)" />
      <${Stat} label="Fastest" value="0.83" unit="ms" hint="ResNet-18 on GTX 1060" />
      <${Stat} label="Loading" loading />
    </div>
    <div class="grid-2">
      <${Card}
        title="Card with actions"
        subtitle="Cards group related content."
        actions=${html`<${Button} size="sm" icon="pencil">Edit</${Button}>`}
        footer=${html`<${Button} variant="secondary">Cancel</${Button}><${Button} variant="primary">Save</${Button}>`}
      >
        <${KeyValue}
          items=${[
            ["Load method", "Full nn.Module pickle"],
            ["Weights", html`<${HashText} value="2c4f1d0b9a8e7f6c5d4b3a29181706f5e4d3c2b1a09f8e7d6c5b4a3928170615" />`],
            ["Parameters", fmtInt(11689512)],
            ["Precision", html`fp32 <span class="muted">· dtype of the parameters</span>`],
            ["Created", html`<${RelTime} value=${new Date(Date.now() - 3 * 60e3).toISOString()} />`],
          ]}
        />
      </${Card}>
      <${Card} title="Badges, code, tooltips">
        <div class="stack gap-16">
          <div class="row row-wrap gap-6">
            <${Badge}>Subtle</${Badge}><${Badge} variant="outline">Outline</${Badge}><${Badge} variant="solid">Solid</${Badge}>
            <${Badge} icon="circle-check" variant="outline">Complete</${Badge}><${Badge} icon="triangle-alert">Partial</${Badge}>
            <${Badge} variant="danger" icon="circle-x">Failed</${Badge}><${Badge} mono size="sm">fp32</${Badge}>
          </div>
          <${Code}>${'{\n  "format": "airchitec.veloarch_handoff",\n  "format_version": "1.0",\n  "model_id": "wl_va_resnet18_1x3x224x224"\n}'}</${Code}>
          <div class="row row-wrap gap-12">
            <${Code} inline>/data/var/models</${Code}>
            <${CopyButton} text="copied text" iconOnly=${false} />
            <${Tooltip} text="A tooltip explains without cluttering."><span class="has-tip th-tip">Hover me</span></${Tooltip}>
          </div>
        </div>
      </${Card}>
    </div>
    <${Section} title="A section" description="Sections structure long pages." actions=${html`<${Button} size="sm" icon="plus">Add</${Button}>`}>
      <p class="muted">Section content goes here.</p>
    </${Section}>
  </div>`;
}

const JOBS = [
  normalizeJob({ id: "g1", kind: "analyze", status: "queued", progress: {}, elapsed_s: 0, title: "Analyse resnet18_full.pt" }, "velo"),
  normalizeJob({ id: "g2", kind: "handoff", status: "running", progress: { stage: "validating" }, elapsed_s: 14.2, title: "Attach ResNet-18 to the use case" }, "velo"),
  normalizeJob({ id: "g3", kind: "explore", status: "running", params: { scenario: "veloarch", ucs: ["UC_A", "UC_B", "UC_C"] }, progress: { uc: "UC_B", uc_index: 1, n_ucs: 3, stage: "sample", done: 812, total: 2000 } }, "air"),
  normalizeJob({ id: "g4", kind: "analyze", status: "done", progress: { stage: "done" }, elapsed_s: 8.6, title: "Analyse simple_unet.pth" }, "velo"),
  normalizeJob({ id: "g5", kind: "explore", status: "failed", params: { scenario: "veloarch", ucs: ["UC_A"] }, progress: {}, error: "ValueError: UC_A has no workload with a rate: give one when assigning\nTraceback (most recent call last):\n  File \"jobs.py\", line 58, in run" }, "air"),
];

function Feedback() {
  const [reloading, setReloading] = useState(true);
  return html`<div class="stack gap-24">
    <div class="grid-2">
      <div class="stack gap-8">
        <${Callout} kind="info" title="Two latencies">Ideal: whole-model roofline, perfect overlap. Layer by layer: each layer bounded separately, no fusion.</${Callout}>
        <${Callout} kind="success" title="Model attached">ResNet-18 is now the primary AI workload of Use case A.</${Callout}>
        <${Callout} kind="warning" title="Partial analysis" actions=${html`<${Button} size="sm">Show the layers</${Button}>`}>The forward pass failed after 12 layers; totals cover the layers that ran.</${Callout}>
        <${Callout} kind="error" title="The upload failed" onDismiss=${() => toast("Dismissed")}>The weights do not match the model class: 0 of 22 tensors matched.</${Callout}>
      </div>
      <div class="stack gap-8">
        <${ErrorPanel} error=${new ApiError("The analysis took longer than 300 s and was stopped.", { status: 504, url: "/api/models" })} onRetry=${() => toast("Retry")} />
        <div class="card" style="padding:16px">
          <div class="stack gap-16">
            <div class="row gap-24 row-wrap"><${Spinner} /><${Spinner} label="Loading the models…" /></div>
            <${Progress} value=${0.62} label="Uploading weights" />
            <${Progress} indeterminate label="Exporting the ONNX model" />
          </div>
        </div>
      </div>
    </div>
    <div class="grid-2">
      <${EmptyState}
        icon="boxes"
        title="No models yet"
        description="Upload a PyTorch model or start with one of the bundled samples."
        action=${html`<${Button} variant="primary" icon="upload">Add model</${Button}><${Button} icon="boxes">Try a sample</${Button}>`}
      />
      <div class="stack gap-12">
        <${EmptyState} compact icon="search" title="No matches" description="Nothing matches “transformer”." />
        <div class="card">
          <div class="row row-between" style="padding:8px 12px;border-bottom:1px solid var(--border)">
            <span class="small muted">Reloading keeps the content at 60 % opacity</span>
            <${Toggle} checked=${reloading} onChange=${setReloading} aria-label="Reloading" />
          </div>
          <${Loading} loading=${reloading}><div style="padding:16px"><${KeyValue} items=${[["Models", "4"], ["Hardware", "6"]]} /></div></${Loading}>
        </div>
      </div>
    </div>
    <${Block} label="Job progress: queued · running · two levels · done · failed">
      <div class="grid-2" style="align-items:start">
        ${JOBS.map((job) => html`<${JobProgress} key=${job.id} job=${job} onCancel=${job.active ? () => toast("Cancel requested") : null} />`)}
      </div>
    </${Block}>
    <${Block} label="Toasts">
      <div class="row row-wrap gap-8">
        <${Button} onClick=${() => toast("Model analysed.")}>Info</${Button}>
        <${Button} onClick=${() => toast.success("Saved: the study is up to date.")}>Success</${Button}>
        <${Button} onClick=${() => toast.warning("The analysis is partial.", { title: "Check the layers" })}>Warning</${Button}>
        <${Button} onClick=${() => toast.error("The server could not complete the request.", { title: "Upload failed", action: { label: "Retry", onClick: () => toast("Retrying") } })}>Error</${Button}>
      </div>
    </${Block}>
  </div>`;
}

function Overlays() {
  const [dialog, setDialog] = useState(null);
  const [drawer, setDrawer] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [name, setName] = useState("Edge NPU");
  const close = () => setDialog(null);
  return html`<div class="row row-wrap gap-8">
    <${Button} variant="primary" class="js-open-dialog" onClick=${() => setDialog("md")}>Open dialog</${Button}>
    <${Button} onClick=${() => setDialog("lg")}>Large dialog</${Button}>
    <${Button} onClick=${() => setConfirmOpen(true)}>Confirm dialog (async)</${Button}>
    <${Button}
      variant="danger-ghost"
      icon="trash-2"
      onClick=${async () => toast((await confirm({ title: "Delete ResNet-18?", message: "Its analysis and model packages are removed. This cannot be undone.", confirmLabel: "Delete", danger: true })) ? "Deleted" : "Kept")}
    >confirm() helper</${Button}>
    <${Button} icon="panel-right" onClick=${() => setDrawer(true)}>Drawer</${Button}>

    <${Dialog}
      open=${dialog === "md"}
      title="New architecture"
      description="Values in the units shown; VeloArch converts them to SI."
      onClose=${close}
      footer=${html`<${Button} variant="secondary" onClick=${close}>Cancel</${Button}><${Button} variant="primary" onClick=${() => { close(); toast.success("Architecture saved."); }}>Save architecture</${Button}>`}
    >
      <div class="form-stack">
        <${Field} label="Name" required><${Input} value=${name} onChange=${setName} /></${Field}>
        <div class="form-grid">
          <${Field} label="MAC units" hint="Multiply-accumulate units."><${NumberInput} value=${1024} onChange=${() => {}} integer /></${Field}>
          <${Field} label="Clock"><${NumberInput} value=${1} onChange=${() => {}} unit="GHz" /></${Field}>
        </div>
        <${Callout} kind="info">Peak 2.05 TFLOP/s · ridge point 20.5 FLOP/B · 2.3 W at peak.</${Callout}>
      </div>
    </${Dialog}>
    <${Dialog} open=${dialog === "lg"} size="lg" title="Model package" onClose=${close} footer=${html`<${Button} variant="primary" onClick=${close}>Done</${Button}>`}>
      <${Code} maxHeight=${260}>${JSON.stringify({ format: "airchitec.veloarch_handoff", format_version: "1.0", model_id: "wl_va_resnet18_1x3x224x224", totals: { ops: 3628146688, memory_bytes: 57256608, ops_per_mac: 2, counted_layers: ["Conv2d", "Linear"] } }, null, 2)}</${Code}>
    </${Dialog}>
    <${ConfirmDialog}
      open=${confirmOpen}
      title="Run the exploration?"
      message="The exploration engine explores Use case A for this study. With the quick profile this takes seconds."
      confirmLabel="Run exploration"
      onCancel=${() => setConfirmOpen(false)}
      onConfirm=${() => new Promise((resolve) => setTimeout(() => { setConfirmOpen(false); toast.success("Exploration started."); resolve(); }, 900))}
    />
    <${Drawer} open=${drawer} title="Model details" onClose=${() => setDrawer(false)} footer=${html`<${Button} onClick=${() => setDrawer(false)}>Close</${Button}>`}>
      <${KeyValue} items=${[["Name", "ResNet-18"], ["Task", "Classification"], ["Input", fmtShape([1, 3, 224, 224])], ["FLOPs", fmtFlops(3.628e9)]]} />
    </${Drawer}>
  </div>`;
}

function Tables() {
  const [selected, setSelected] = useState(["m_1"]);
  const columns = [
    { key: "name", label: "Name", sortable: true, render: (m) => html`<a href="#/dev/ui" onClick=${(e) => e.preventDefault()}>${m.name}</a>` },
    { key: "task", label: "Task", sortable: true, muted: true, render: (m) => m.task.replace("_", " ") },
    { key: "shape", label: "Input", mono: true, render: (m) => (m.shape ? fmtShape(m.shape) : null) },
    { key: "ops", label: "FLOPs", align: "right", sortable: true, render: (m) => fmtFlops(m.ops) },
    { key: "bytes", label: "Memory", align: "right", sortable: true, render: (m) => fmtBytes(m.bytes) },
    { key: "ai", label: "Intensity", align: "right", sortable: true, title: "Arithmetic intensity: FLOPs per byte of memory traffic", sortValue: (m) => m.ops / m.bytes, render: (m) => fmtIntensity(m.ops / m.bytes) },
    { key: "params", label: "Parameters", align: "right", sortable: true, render: (m) => (m.params ? fmtInt(m.params) : null) },
    {
      key: "status",
      label: "Status",
      render: (m) =>
        m.partial
          ? html`<${Tooltip} text="The forward pass failed: totals cover the layers that ran."><span class="status status-warning"><${Icon} name="triangle-alert" size=${14} />Partial</span></${Tooltip}>`
          : html`<span class="status"><${Icon} name="circle-check" size=${14} />Complete</span>`,
    },
    { key: "created", label: "Created", sortable: true, sortValue: (m) => m.created, render: (m) => html`<${RelTime} value=${new Date(m.created).toISOString()} />` },
    {
      key: "actions",
      label: "",
      className: "col-actions",
      render: (m) => html`<${Menu} label=${`Actions for ${m.name}`} items=${[{ label: "Open", icon: "external-link" }, { label: "Compare on hardware", icon: "chart-spline" }, { label: "Start a study", icon: "flask-conical" }, { divider: true }, { label: "Delete", icon: "trash-2", danger: true }]} />`,
    },
  ];
  const many = useMemo(() => Array.from({ length: 24 }, (_, i) => ({ index: i, name: `layer${i + 1}.conv`, type: i % 5 === 4 ? "Linear" : "Conv2d", ops: 2.1e8 / (1 + (i % 7)), share: 1 / (3 + i) })), []);
  return html`<div class="stack gap-24">
    <${Block} label="Sortable, selectable, clickable rows, tooltips in headers, row menu">
      <${Table}
        columns=${columns}
        rows=${MODELS}
        selectable
        selected=${selected}
        onSelect=${setSelected}
        defaultSort=${{ key: "created", dir: "desc" }}
        onRowClick=${(m) => toast(`Open ${m.name}`)}
        ariaLabel="Models"
      />
    </${Block}>
    <div class="grid-2">
      <${Block} label="Dense, sticky header, own scroll (max-height)">
        <${Table}
          dense
          stickyHeader
          maxHeight=${260}
          columns=${[
            { key: "index", label: "#", align: "right" },
            { key: "name", label: "Layer", mono: true },
            { key: "type", label: "Type" },
            { key: "ops", label: "FLOPs", align: "right", render: (r) => fmtFlops(r.ops) },
            { key: "share", label: "Share", align: "right", render: (r) => fmtPct(r.share) },
          ]}
          rows=${many}
          rowKey="index"
        />
      </${Block}>
      <div class="stack gap-16">
        <${Block} label="Empty"><${Table} columns=${[{ key: "a", label: "Workload" }, { key: "b", label: "Status" }]} rows=${[]} empty="No model packages yet." /></${Block}>
        <${Block} label="Loading"><${Table} columns=${[{ key: "a", label: "Workload" }, { key: "b", label: "Status" }]} rows=${[]} loading /></${Block}>
        <${Card} title="Table inside a card" padded=${false}>
          <${Table} dense columns=${[{ key: "name", label: "Hardware" }, { key: "peak", label: "Peak", align: "right", render: (h) => fmtSI(h.peak, "FLOP/s") }, { key: "bw", label: "Bandwidth", align: "right", render: (h) => fmtSI(h.bw, "B/s") }]} rows=${HARDWARE} />
        </${Card}>
      </div>
    </div>
  </div>`;
}

function HeatTable() {
  const columns = [
    { key: "uc", label: "Use case", className: "cell-strong" },
    ...FIT.archs.map((a, i) => ({
      key: a,
      label: a,
      align: "center",
      className: "heat-cell",
      cellStyle: (r) => heatStyle(r.v[i], 0, 1),
      render: (r) => fmtNum(r.v[i], 2),
    })),
  ];
  return html`<div>
    <${Table} columns=${columns} rows=${FIT.rows} rowKey="uc" ariaLabel="Fit of each architecture to each use case" />
    <div class="heat-legend"><span>Fit 0</span><span class="heat-ramp"></span><span>1</span></div>
  </div>`;
}

function Charts() {
  const { resolvedTheme } = useApp();
  const line = useMemo(lineChart, []);
  const bars = useMemo(groupedBarChart, []);
  const hbar = useMemo(horizontalBarChart, []);
  const roof = useMemo(rooflineChart, []);
  return html`<div class="stack gap-16">
    <div class="grid-2" style="align-items:start">
      <${Card} title="Line" subtitle="Latency by batch size · log scale">
        <${Chart} option=${line.option} table=${line.table} height=${280} ariaLabel="Latency of ResNet-18 by batch size on three hardware targets" />
      </${Card}>
      <${Card} title="Grouped bar" subtitle="Latency per model and hardware">
        <${Chart} option=${bars.option} table=${bars.table} height=${280} ariaLabel="Latency of three models on three hardware targets" />
      </${Card}>
      <${Card} title="Horizontal bar" subtitle="FLOPs by layer type · one series, direct labels">
        <${Chart} option=${hbar.option} table=${hbar.table} height=${248} ariaLabel="FLOPs by layer type" />
      </${Card}>
      <${Card} title="Roofline" subtitle="Log-log · one roofline per hardware, shape per model">
        <${Chart} option=${roof.option} table=${roof.table} height=${300} ariaLabel="Roofline of three hardware targets with three models" />
      </${Card}>
    </div>
    <${Card} title="Heat-map table" subtitle=${`Fit of architectures to use cases · grey ramp (${resolvedTheme} theme)`}>
      <${HeatTable} />
    </${Card}>
    <p class="small muted">Grey steps of the ${resolvedTheme} theme: ${chartTheme().steps.join(", ")}.</p>
  </div>`;
}

function ScenarioDemo() {
  const { needScenario, openNewScenario, scenario, available } = useScenario();
  if (!available) return html`<p class="small muted">The exploration engine is not installed: the data scope helpers are inactive.</p>`;
  return html`<div class="row row-wrap gap-8">
    <${Button}
      icon="database"
      class="js-need-scenario"
      onClick=${async () => {
        const name = await needScenario("This sample edit is kept in a study: the base data is read-only.");
        toast(name ? `Continuing in the data set “${name}”.` : "Cancelled: no study chosen.");
      }}
    >needScenario()</${Button}>
    <${Button} icon="plus" onClick=${async () => toast(`Result: ${(await openNewScenario()) || "cancelled"}`)}>openNewScenario()</${Button}>
    <span class="small muted">Current data scope: <b>${scenario}</b>. In the base data needScenario() asks to open or create a study; otherwise it continues at once.</span>
  </div>`;
}

const DEMO_STUDY = {
  id: "st-demo-0000",
  name: "ResNet-18 on a smart camera",
  steps: { model: "done", hardware: "done", usecase: "done", explore: "ready", results: "blocked", report: "ready" },
  blocked_reason: { results: "Run the exploration first." },
};

function StudyParts() {
  return html`<div class="stack gap-24">
    <${Block} label="StepStrip: done · to do · not available yet (sizes md and sm, with the count)">
      <div class="row row-wrap gap-24">
        <${StepStrip} study=${DEMO_STUDY} />
        <${StepStrip} study=${DEMO_STUDY} size="sm" labels />
        <${StepStrip} steps=${{ model: "done", hardware: "done", usecase: "done", explore: "done", results: "ready", report: "ready" }} labels />
      </div>
    </${Block}>
    <${Block} label="StepFooter (not sticky here): Back to the previous step, Continue to the next; blocked → disabled with the reason">
      <div class="gallery-footer-demo stack gap-12">
        <${StepFooter} study=${DEMO_STUDY} step="hardware" class="is-static" />
        <${StepFooter} study=${DEMO_STUDY} step="explore" class="is-static" />
        <${StepFooter} study=${DEMO_STUDY} step="model" next=${{ disabled: true, reason: "Wait for the analysis to finish." }} class="is-static" />
      </div>
    </${Block}>
  </div>`;
}

function AirHelpers() {
  const [showHtml, setShowHtml] = useState(true);
  return html`<div class="stack gap-24">
    <${ScenarioDemo} />
    <div class="grid-2">
      <${Card} title="Provenance">
        <div class="stack gap-16">
          <div class="row row-wrap gap-12">
            ${SOURCES.map((s) => html`<span class="row gap-6" key=${s}><${ProvBadge} source=${s} reference="Sample reference (ASSUMPTIONS A-312)" uncertainty=${0.1} /><span class="small muted">${s}</span></span>`)}
          </div>
          <${ProvLegend} />
          <div class="row row-wrap gap-12">
            <${TrustChip} trust=${{ level: "medium", n_parameters: 42, counts: { assumption: 12, estimate: 5, document: 20, partner: 3, calibrated: 2 }, weakest: ["clock frequency", "static power (D-417)"] }} />
            <${Quantity} q=${{ value: 30, unit: "1/s", source: "assumption", ref: "Set in scenario study-b on 2026-12-10 (ASSUMPTIONS A-312)" }} />
            <${OriginBadge} origin="user" /><${OriginBadge} origin="adjusted" />
          </div>
          <${PointName} n=${["Matrix engine ×4 · tightly coupled", "low-clock host"]} id="mx-engine.tc.x4.low-clock" />
          <${HashText} value="9f2c4d1e8b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d" />
        </div>
      </${Card}>
      <${Card} title="Plain text" subtitle="plain(): internal codes removed, input tags in words">
        <div class="stack gap-12">
          ${PLAIN_SAMPLES.map(
            (s) => html`<div key=${s} class="stack gap-4">
              <span class="small muted mono">${s}</span>
              <span>${plain(s)}</span>
            </div>`,
          )}
        </div>
      </${Card}>
    </div>
    <div class="grid-2">
      <${Card} title="Server diagram" subtitle="An SVG shown as an image: grey, inverted in the dark theme">
        <${AirDiagram} svg=${SAMPLE_SVG} title="Block diagram (sample)" filename="sample.svg" />
      </${Card}>
      <${Card} title="Sanitised HTML" actions=${html`<${Toggle} checked=${showHtml} onChange=${setShowHtml} aria-label="Show the sanitised result" />`}>
        ${showHtml ? html`<${SafeHtml} html=${SAMPLE_HTML} />` : html`<${Code} wrap>${SAMPLE_HTML}</${Code}>`}
      </${Card}>
    </div>
  </div>`;
}

export default function ComponentGallery() {
  const { theme, setTheme } = useApp();
  return html`<${PageHeader}
      title="Component gallery"
      description="Every component of the VeloArch design system in the current theme. For visual QA; not linked from the navigation."
      actions=${html`<${Segmented}
        value=${theme}
        onChange=${setTheme}
        ariaLabel="Theme"
        options=${[{ value: "light", label: "Light", icon: "sun" }, { value: "dark", label: "Dark", icon: "moon" }, { value: "system", label: "System", icon: "sun-moon" }]}
      />`}
    />
    <nav class="gallery-nav" aria-label="Gallery sections">
      ${SECTIONS.map(([id, label]) => html`<${Button} key=${id} size="sm" variant="secondary" onClick=${() => scrollTo(id)}>${label}</${Button}>`)}
    </nav>
    <${Section} id="gallery-foundations" title="Foundations"><${Foundations} /></${Section}>
    <${Section} id="gallery-buttons" title="Buttons"><${Buttons} /></${Section}>
    <${Section} id="gallery-forms" title="Forms" description="Fields label their control; errors replace nothing and stay next to the field."><${Forms} /></${Section}>
    <${Section} id="gallery-navigation" title="Navigation"><${Navigation} /></${Section}>
    <${Section} id="gallery-content" title="Content"><${Content} /></${Section}>
    <${Section} id="gallery-feedback" title="Feedback"><${Feedback} /></${Section}>
    <${Section} id="gallery-overlays" title="Overlays" description="Dialogs trap focus, close with Esc and return focus to the button that opened them."><${Overlays} /></${Section}>
    <${Section} id="gallery-tables" title="Tables"><${Tables} /></${Section}>
    <${Section} id="gallery-charts" title="Charts" description="Identity by grey step, marker shape and dash; every chart has a table twin."><${Charts} /></${Section}>
    <${Section} id="gallery-study" title="Study" description="The workflow parts of lib/study.js: progress strip and the step footer."><${StudyParts} /></${Section}>
    <${Section} id="gallery-airchitec" title="Exploration helpers" description="lib/airchitec.js: provenance, trust, data scope, diagrams and reports of the exploration engine."><${AirHelpers} /></${Section}>`;
}
