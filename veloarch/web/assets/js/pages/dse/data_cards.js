// Library › IP cards: the processing elements the exploration engine builds architectures from (generic templates,
// host cores), each value with its source; one card's values with inline numeric edits in the study data, its request
// sheet, and add / duplicate / adjust / remove. Routes: #/library/cards and #/library/cards/<id>.
import { html, useMemo, useState } from "../../lib/preact.js";
import { air, airUrl, downloadBlob, useApi, withScenario } from "../../lib/api.js";
import { useSession } from "../../lib/session.js";
import { DASH, fmtInt, fmtNum, fmtPct, isNum, plural } from "../../lib/format.js";
import { navigate } from "../../lib/router.js";
import { OriginBadge, ProvBadge, SOURCES, TrustChip, useAirData } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  ColumnsMenu,
  CopyButton,
  Details,
  Dialog,
  EmptyState,
  ErrorPanel,
  Icon,
  IconButton,
  KeyValue,
  Loading,
  Menu,
  NumberInput,
  PageHeader,
  SearchInput,
  Section,
  Segmented,
  Select,
  Stat,
  Table,
  Toolbar,
  InfoTip,
  icon,
  toast,
  visibleColumns,
} from "../../lib/components.js";
import {
  FAMILY_LABEL,
  LIB,
  Markdown,
  QVal,
  RemoveDialog,
  ScopeNote,
  WHY,
  cardTypeLabel,
  classLabel,
  engineText,
  errorText,
  fmtExact,
  sourceWord,
  unitText,
  useCardVocab,
  useScope,
  useShownColumns,
  useWrite,
} from "./data_common.js";

const enc = encodeURIComponent;

export default function CardsPage({ params }) {
  if (params && params.id) return html`<${CardPage} id=${params.id} />`;
  return html`<${CardList} />`;
}

const weakShare = (c) => {
  const n = Object.values(c.sources || {}).reduce((a, b) => a + b, 0);
  return n ? ((c.sources.assumption || 0) + (c.sources.estimate || 0)) / n : null;
};

function useGuard() {
  const scope = useScope();
  return async (reason, fn) => {
    const name = await scope.needScenario(reason);
    if (name) fn(name);
  };
}

export function ProvMix({ sources }) {
  const entries = SOURCES.filter((s) => sources && sources[s]);
  if (!entries.length) return html`<span class="dash">${DASH}</span>`;
  return html`<span class="dd-prov-mix">
    ${entries.map((s) => html`<span key=${s} data-tip=${`${plural(sources[s], "value")} from ${(sourceWord[s] || s).toLowerCase()}`}><${ProvBadge} source=${s} />${fmtInt(sources[s])}</span>`)}
  </span>`;
}

function WeakShare({ value }) {
  if (!isNum(value)) return html`<span class="dash">${DASH}</span>`;
  return html`<span class="dd-share" data-tip="Share of the card's values that are assumptions or estimates">
    <span class="num">${fmtPct(value, 0)}</span>
    <span class="dd-share-bar" aria-hidden="true"><span style=${`width:${Math.round(value * 100)}%`}></span></span>
  </span>`;
}

// ------------------------------------------------------------------------------------------------ dialogs
function Choice({ iconName, title, text, children }) {
  return html`<div class="dd-choice">
    <div class="dd-choice-icon" aria-hidden="true"><${Icon} name=${iconName} size=${18} /></div>
    <div class="dd-choice-body">
      <div class="dd-choice-title">${title}</div>
      ${text ? html`<p class="dd-choice-text">${text}</p>` : null}
      <div class="dd-choice-actions">${children}</div>
    </div>
  </div>`;
}

function NewCardDialog({ open, onClose, cards }) {
  const [from, setFrom] = useState("");
  const options = (cards || []).map((c) => ({ value: c.id, label: c.name && c.name !== c.id ? `${c.name} (${c.id})` : c.id }));
  const chosen = from || (options[0] && options[0].value) || "";
  return html`<${Dialog}
    open=${open}
    size="md"
    title="Add an IP card"
    onClose=${onClose}
    footer=${html`<${Button} variant="secondary" onClick=${onClose}>Cancel</${Button}>`}
  >
    <div class="dd-choices">
      <${Choice}
        iconName=${icon("pencil-ruler")}
        title="Describe by hand"
        text="An accelerator or a function unit, step by step."
      >
        <${Button} size="sm" href=${LIB.newCard()} onClick=${onClose} iconRight="arrow-right">Open wizard</${Button}>
      </${Choice}>
      <${Choice}
        iconName=${icon("copy")}
        title="Duplicate an existing card"
        text="Copied values become your assumptions."
      >
        <div class="dd-choice-copy">
          <${Select} size="sm" value=${chosen} options=${options} aria-label="Card to duplicate" onChange=${setFrom} />
          <${Button} size="sm" disabled=${!chosen} href=${chosen ? LIB.newCard(chosen) : undefined} onClick=${onClose}>Duplicate</${Button}>
        </div>
      </${Choice}>
    </div>
  </${Dialog}>`;
}

export function RequestSheetDialog({ open, id, name, onClose }) {
  const scope = useScope();
  const path = id ? withScenario(`/api/cards/${enc(id)}/request-sheet`, scope.scenario) : null;
  const { data, error, loading, reload } = useApi(() => air.get(path), [path], { enabled: !!(open && path) });
  const text = typeof data === "string" ? data : "";
  return html`<${Dialog}
    open=${open}
    size="lg"
    title="Request sheet"
    description=${name || id}
    onClose=${onClose}
    footer=${html`
      ${text ? html`<${CopyButton} text=${text} iconOnly=${false} label="Copy text" size="md" variant="secondary" />` : null}
      <${Button} variant="secondary" icon="download" disabled=${!text} href=${text ? airUrl(path) : undefined} download=${`request_sheet_${id}.md`}>Download (.md)</${Button}>
      <${Button} variant="primary" onClick=${onClose}>Close</${Button}>
    `}
  >
    <div class="stack gap-16">
      <p class="small muted">What to ask the IP owner. Nothing is sent.</p>
      ${error && !text
        ? html`<${ErrorPanel} title="The request sheet could not be loaded" error=${error} onRetry=${reload} />`
        : !text || loading
          ? html`<${Loading} label="Preparing the request sheet…" />`
          : html`<${Markdown} text=${text} />`}
    </div>
  </${Dialog}>`;
}

// ------------------------------------------------------------------------------------------------ list
const FAMILIES = [
  { value: "all", label: "All" },
  { value: "ai_numeric", label: "AI and numeric" },
  { value: "non_ai", label: "Functions" },
];

function CardList() {
  const scope = useScope();
  // without partner IP in the explorations, partner-type cards are the visitor's own
  const ownWords = useSession().partner_ips_in_explorations === false;
  const guard = useGuard();
  const { data, error, loading, reload } = useAirData("/api/cards");
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState("all");
  const [cls, setCls] = useState("");
  const [type, setType] = useState("");
  const [dialog, setDialog] = useState(null);
  const [shownCols, setShownCols] = useShownColumns("cards", ["class", "card_type", "partner", "weak"]);

  const cards = Array.isArray(data) ? data : [];
  const classes = useMemo(() => [...new Set(cards.filter((c) => family === "all" || c.family === family).map((c) => c.class))].sort(), [data, family]);
  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      cards.filter(
        (c) =>
          (family === "all" || c.family === family) &&
          (!cls || c.class === cls) &&
          (!type || c.card_type === type) &&
          (!q || `${c.id} ${c.name || ""} ${c.partner || ""} ${c.class || ""}`.toLowerCase().includes(q)),
      ),
    [data, family, cls, type, q],
  );

  const actions = (c) => [
    { label: "Open", icon: icon("arrow-right"), href: LIB.card(c.id) },
    { label: "Request sheet…", icon: icon("file-text"), onClick: () => setDialog({ type: "sheet", card: c }) },
    { divider: true },
    { label: c.origin === "user" ? "Edit" : "Adjust in this study", icon: icon("pencil"), onClick: () => guard(WHY.card, () => navigate(LIB.editCard(c.id))) },
    { label: "Duplicate", icon: icon("copy"), onClick: () => guard(WHY.card, () => navigate(LIB.newCard(c.id))) },
    { divider: true },
    {
      label: c.origin === "user" ? "Remove…" : "Hide in this study…",
      icon: icon(c.origin === "user" ? "trash-2" : "eye-off"),
      danger: true,
      onClick: () => guard(WHY.remove, () => setDialog({ type: "remove", card: c })),
    },
  ];

  const columns = [
    {
      key: "name",
      label: "IP card",
      sortable: true,
      sortValue: (c) => (c.name || c.id).toLowerCase(),
      render: (c) => html`<div class="dd-namecell">
        <div class="row gap-6 row-wrap"><a href=${LIB.card(c.id)} class="dd-name">${c.name || c.id}</a><${OriginBadge} origin=${c.origin} /></div>
        <div class="dd-sub mono">${c.id}</div>
      </div>`,
    },
    {
      key: "class",
      label: "Kind",
      sortable: true,
      sortValue: (c) => classLabel(c.class),
      render: (c) => html`<span data-tip=${FAMILY_LABEL[c.family] || c.family}>${classLabel(c.class)}</span>`,
    },
    { key: "card_type", label: "Type", nowrap: true, sortable: true, render: (c) => cardTypeLabel(c.card_type) },
    { key: "partner", label: ownWords ? "Organisation" : "Partner", muted: true, sortable: true },
    { key: "sources", label: "Values by source", render: (c) => html`<${ProvMix} sources=${c.sources} />` },
    {
      key: "weak",
      label: "Assumed",
      title: "Share of the card's values that are assumptions or estimates",
      align: "right",
      sortable: true,
      sortFirst: "desc",
      sortValue: (c) => weakShare(c),
      render: (c) => html`<${WeakShare} value=${weakShare(c)} />`,
    },
    {
      key: "calibrated",
      label: "Calibrated",
      sortable: true,
      sortValue: (c) => !!c.calibrated,
      render: (c) => (c.calibrated ? html`<span class="status"><${Icon} name="circle-check" size=${14} />Yes</span>` : html`<span class="muted">No</span>`),
    },
    { key: "actions", label: "", className: "col-actions", render: (c) => html`<${Menu} items=${actions(c)} label=${`Actions for ${c.name || c.id}`} />` },
  ];

  const ai = cards.filter((c) => c.family === "ai_numeric").length;
  const calibrated = cards.filter((c) => c.calibrated).length;
  const partner = cards.filter((c) => c.card_type === "partner").length;
  const filtered = shown.length !== cards.length;
  // partner cards exist only when a visitor makes one: their filter and column only then
  const listColumns = partner ? columns : columns.filter((c) => c.key !== "partner" && c.key !== "card_type");

  return html`<${PageHeader}
      title="IP cards"
      description="The building blocks of every architecture."
      meta=${html`<${ScopeNote} scope=${scope} />`}
      actions=${html`<${Button} variant="primary" icon="plus" onClick=${() => setDialog({ type: "new" })}>Add IP card</${Button}>`}
    />
    ${error && !data
      ? html`<${ErrorPanel} title="The IP cards could not be loaded" error=${error} onRetry=${reload} />`
      : !data
        ? html`<${Loading} label="Loading the IP cards…" />`
        : html`
            <div class="stat-grid dd-stats-4 mb-24">
              <${Stat} label="IP cards" value=${fmtInt(cards.length)} icon="package" />
              <${Stat} label="AI and numeric" value=${fmtInt(ai)} icon="cpu" title=${`${fmtInt(cards.length - ai)} function units`} />
              ${partner
                ? html`<${Stat} label=${ownWords ? "Your IP" : "Partner IPs"} value=${fmtInt(partner)} icon="handshake" title=${`${fmtInt(cards.length - partner)} generic templates`} />`
                : html`<${Stat} label="Function units" value=${fmtInt(cards.length - ai)} icon="shield" />`}
              <${Stat} label="Calibrated" value=${fmtInt(calibrated)} icon="gauge" title="Corrected with measurements" />
            </div>
            <${Toolbar}>
              <${SearchInput} value=${query} onChange=${setQuery} placeholder=${partner && !ownWords ? "Search name, id or partner" : "Search name or id"} ariaLabel="Search IP cards" class="dd-search" />
              <${Segmented} size="sm" value=${family} onChange=${(v) => { setFamily(v); setCls(""); }} options=${FAMILIES} ariaLabel="Family" />
              <${Select}
                size="sm"
                class="dd-filter"
                value=${cls}
                aria-label="Class"
                options=${[{ value: "", label: "All classes" }, ...classes.map((c) => ({ value: c, label: classLabel(c) }))]}
                onChange=${setCls}
              />
              ${partner
                ? html`<${Select}
                    size="sm"
                    class="dd-filter"
                    value=${type}
                    aria-label="Type"
                    options=${[{ value: "", label: "All types" }, { value: "partner", label: ownWords ? "Your IP" : "Partner IPs" }, { value: "generic", label: "Generic templates" }]}
                    onChange=${setType}
                  />`
                : null}
              <span class="dd-count">${filtered ? `${fmtInt(shown.length)} of ${fmtInt(cards.length)}` : plural(cards.length, "card")}</span>
              <${ColumnsMenu} columns=${listColumns} shown=${shownCols} onChange=${setShownCols} fixed=${["name"]} />
            </${Toolbar}>
            <${Loading} loading=${loading}>
              <${Table}
                columns=${visibleColumns(listColumns, shownCols, ["name"])}
                rows=${shown}
                rowKey="id"
                defaultSort=${{ key: "name", dir: "asc" }}
                onRowClick=${(c) => navigate(LIB.card(c.id))}
                ariaLabel="IP cards"
                empty=${html`<div class="stack gap-8" style="align-items:center">
                  <span>No card matches.</span>
                  <${Button} size="sm" variant="ghost" onClick=${() => { setQuery(""); setFamily("all"); setCls(""); setType(""); }}>Clear the filters</${Button}>
                </div>`}
              />
            </${Loading}>
          `}
    <${NewCardDialog} open=${dialog && dialog.type === "new"} cards=${cards} onClose=${() => setDialog(null)} />
    <${RequestSheetDialog}
      open=${dialog && dialog.type === "sheet"}
      id=${dialog && dialog.card && dialog.card.id}
      name=${dialog && dialog.card && dialog.card.name}
      onClose=${() => setDialog(null)}
    />
    <${RemoveDialog}
      open=${dialog && dialog.type === "remove"}
      kind="pe_card"
      id=${dialog && dialog.card && dialog.card.id}
      name=${dialog && dialog.card && dialog.card.name}
      onClose=${() => setDialog(null)}
      onDone=${() => setDialog(null)}
    />`;
}

// ------------------------------------------------------------------------------------------------ one card
const LEAF_WORDS = {
  frequency: "Clock frequency",
  static_power: "Static power",
  active_power: "Active power",
  area: "Area",
  throughput: "Throughput",
  latency: "Latency",
  energy_per_op: "Energy per operation",
  cycles_per_op: "Cycles per operation",
  cycles_per_byte: "Cycles per byte",
  size: "Size",
  bandwidth: "Bandwidth",
  banks: "Banks",
  ports: "Ports",
  pe_count: "Processing elements",
  rows: "Rows",
  cols: "Columns",
  lanes: "Lanes",
  vlen: "Vector length",
  tiles: "Tiles",
  vector_units: "Vector units",
  efficiency: "Efficiency",
  ops_per_cycle: "Operations per cycle",
  mapping_efficiency: "Mapping efficiency",
  initiation_interval: "Initiation interval",
  reconfig_time: "Reconfiguration time",
  accumulator_bytes: "Accumulator width",
  partner: "Partner",
  interfaces: "Interfaces",
  integration: "Integration patterns",
  isa_extensions: "ISA extensions",
  precisions: "Precisions",
  dataflows: "Dataflows",
  properties: "Properties",
  schemes: "Safety schemes",
  asil_capability: "ASIL capability",
  redundancy_factor: "Redundancy factor",
  time_factor: "Time factor",
  double_buffering: "Double buffering",
  local_buffer: "Local buffer",
  declared_performance: "Declared performance",
  function: "Function",
};

/** A readable name for a card field path: "compute.macs_per_cycle.int8" → "MACs per cycle at int8". */
export function fieldLabel(path, card) {
  let parts = String(path).split(".");
  if (parts.length > 1 && parts[parts.length - 1] === "value") parts = parts.slice(0, -1);
  const m = /^(\w+)\[(\d+)\]$/.exec(parts[0]);
  if (m && parts.length > 1) {
    const i = Number(m[2]);
    const list = card && card[m[1]];
    const entry = Array.isArray(list) ? list[i] : null;
    const tail = fieldLabel(parts.slice(1).join("."), null).toLowerCase();
    if (m[1] === "functions") return `${entry && entry.function ? entry.function.replace(/_/g, " ") : `Function ${i + 1}`}: ${tail}`;
    if (m[1] === "buffers") return `${entry && entry.name ? `Buffer “${entry.name}”` : `Buffer ${i + 1}`}: ${tail}`;
    return `${m[1].replace(/_/g, " ")} ${i + 1}: ${tail}`;
  }
  if (parts[0] === "compute" && parts[1] === "macs_per_cycle") return `MACs per cycle at ${parts[2]}`;
  if (parts[0] === "energy" && parts[1] === "per_mac") return `Energy per MAC at ${parts[2]}`;
  if (parts[0] === "energy" && parts[1] === "per_byte") return `Energy per byte, ${parts[2]}`;
  if (parts[0] === "overheads") return `Offload overhead, ${String(parts[1] || "").replace(/_/g, " ")}`;
  if (parts[0] === "size_options") return `Size options: ${fieldLabel(parts[1] || "", null).toLowerCase()}`;
  const last = parts[parts.length - 1].replace(/\[\d+\]$/, "");
  return LEAF_WORDS[last] || last.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function valueText(v) {
  if (v === null || v === undefined || v === "") return DASH;
  if (Array.isArray(v)) return v.length ? v.map((x) => (typeof x === "number" ? fmtExact(x) : String(x))).join(", ") : "None";
  if (typeof v === "number") return fmtExact(v);
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

function EditValue({ row, onSave, disabledReason }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.value);
  const [busy, setBusy] = useState(false);
  const unit = unitText(row.unit);
  if (!editing) {
    return html`<span class="dd-edit">
      <${IconButton}
        icon="pencil"
        size="sm"
        class="dd-edit-btn"
        label=${disabledReason || `Change ${fieldLabel(row.path).toLowerCase()}`}
        onClick=${() => {
          setValue(row.value);
          setEditing(true);
        }}
      />
      <span class="num">${valueText(row.value)}${unit ? ` ${unit}` : ""}</span>
    </span>`;
  }
  const save = async (e) => {
    if (e) e.preventDefault();
    if (value === null || busy) return;
    if (value === row.value) {
      setEditing(false);
      return;
    }
    setBusy(true);
    const ok = await onSave(value);
    setBusy(false);
    if (ok) setEditing(false);
  };
  return html`<form
    novalidate
    class="dd-edit"
    onSubmit=${save}
    onKeyDown=${(e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setEditing(false);
      }
    }}
  >
    <${NumberInput} value=${value} onChange=${setValue} unit=${unit} autofocus aria-label=${`New value of ${fieldLabel(row.path).toLowerCase()}`} />
    <${IconButton} icon="check" size="sm" variant="secondary" label="Save" type="submit" loading=${busy} disabled=${value === null} />
    <${IconButton} icon="x" size="sm" label="Cancel" onClick=${() => setEditing(false)} />
  </form>`;
}

function CardPage({ id }) {
  const scope = useScope();
  const [gone, setGone] = useState(false); // removed here: do not read it again before leaving the page
  const { data, error, loading, reload } = useAirData(`/api/cards/${enc(id)}`, { enabled: !gone });
  if (error && !data) {
    const missing = error.status === 404;
    return html`<${PageHeader} title=${missing ? "IP card not found" : "IP card"} breadcrumb=${[{ label: "IP cards", href: LIB.cards() }, { label: id }]} />
      ${missing
        ? html`<${EmptyState}
            icon="package"
            title="This IP card is not in this data scope"
            description=${scope.isBase ? "It may exist in a study's own data. Choose that study's data, or go back to the list." : "It may have been removed or hidden in this study, or it exists only in another study."}
            action=${html`<${Button} href=${LIB.cards()} icon="arrow-left">All IP cards</${Button}>`}
          />`
        : html`<${ErrorPanel} title="The IP card could not be loaded" error=${error} onRetry=${reload} />`}`;
  }
  if (!data) return html`<${Loading} label="Loading the IP card…" />`;
  return html`<${CardView} data=${data} loading=${loading} scope=${scope} onGone=${() => setGone(true)} />`;
}

const RANK = Object.fromEntries(SOURCES.map((s, i) => [s, i]));

function CardView({ data, loading, scope, onGone }) {
  const guard = useGuard();
  const write = useWrite();
  const [vocab] = useCardVocab();
  const [dialog, setDialog] = useState(null);
  const [sort, setSort] = useState("field");
  const [query, setQuery] = useState("");
  const { card: c, fields = [], origin, trust } = data;
  const name = c.name || c.id;
  const model = vocab && vocab.model_of_class ? vocab.model_of_class[c.pe_class] : undefined;
  const synth = (x) => JSON.stringify(x || {}).includes("SYNTHETIC");
  const calibrations = [
    c.calibration ? { what: "Per-layer cost model", synthetic: synth(c.calibration) } : null,
    ...(c.functions || []).filter((f) => f.calibration).map((f) => ({ what: f.function.replace(/_/g, " "), synthetic: synth(f.calibration) })),
  ].filter(Boolean);
  const anySynthetic = calibrations.some((x) => x.synthetic);
  const calText = calibrations.map((x) => `${x.what}${x.synthetic ? " (synthetic data)" : ""}`).join(", ");

  const q = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const list = fields
      .map((f, i) => ({ ...f, key: `${f.path}#${i}`, label: fieldLabel(f.path, c) }))
      .filter((f) => !q || `${f.path} ${f.label} ${f.ref || ""}`.toLowerCase().includes(q));
    if (sort === "weakest") return [...list].sort((a, b) => (RANK[a.source] ?? 9) - (RANK[b.source] ?? 9) || a.path.localeCompare(b.path));
    return list;
  }, [data, sort, q]);

  const saveValue = (row) => async (value) => {
    try {
      const res = await write("/edit", { kind: "pe_card", id: c.id, path: row.path, value }, { reason: WHY.edit });
      if (res === null) return false;
      toast.success(`${row.label} changed in the study data.`);
      return true;
    } catch (err) {
      toast.error(errorText(err), { title: "The value was not changed" });
      return false;
    }
  };

  const columns = [
    {
      key: "label",
      label: "Field",
      render: (r) => html`<div><span class="dd-field-label-main">${r.label}</span><span class="dd-field-label mono">${r.path}</span></div>`,
    },
    {
      key: "value",
      label: "Value",
      align: "right",
      render: (r) =>
        r.editable && typeof r.value === "number"
          ? html`<${EditValue} row=${r} onSave=${saveValue(r)} />`
          : html`<span class="num">${valueText(r.value)}${r.unit && r.unit !== "1" ? ` ${unitText(r.unit)}` : ""}</span>`,
    },
    {
      key: "source",
      label: "Source",
      nowrap: true,
      render: (r) =>
        r.source
          ? html`<span class="row gap-6"><${ProvBadge} source=${r.source} reference=${r.ref} uncertainty=${r.uncertainty} /><span>${sourceWord[r.source] || r.source}${isNum(r.uncertainty) ? html`<span class="muted"> ±${Math.round(r.uncertainty * 100)}%</span>` : null}</span></span>`
          : null,
    },
    {
      key: "ref",
      label: "Reference",
      render: (r) => {
        const t = engineText(r.ref || "");
        return t ? html`<span class="dd-ref" data-tip=${t}>${t}</span>` : html`<span class="dash">${DASH}</span>`;
      },
    },
  ];

  const menu = [
    { label: "Duplicate", icon: icon("copy"), onClick: () => guard(WHY.card, () => navigate(LIB.newCard(c.id))) },
    { label: "Download as JSON", icon: icon("download"), onClick: () => downloadBlob(c, `${c.id}.json`) },
    { divider: true },
    {
      label: origin === "user" ? "Remove…" : "Hide in this study…",
      icon: icon(origin === "user" ? "trash-2" : "eye-off"),
      danger: true,
      onClick: () => guard(WHY.remove, () => setDialog("remove")),
    },
  ];
  const listOf = (f, words) => (f && Array.isArray(f.value) && f.value.length ? f.value.map((x) => (words ? String(x).replace(/_/g, " ") : String(x))).join(", ") : null);
  const counts = (trust && trust.counts) || {};
  const total = Object.values(counts).reduce((a, b) => a + (b || 0), 0);
  const weakest = ((trust && trust.weakest) || []).slice(0, 6);

  const weak = total ? ((counts.assumption || 0) + (counts.estimate || 0)) / total : null;
  const description = engineText(c.description);

  return html`<${PageHeader}
      title=${name}
      breadcrumb=${[{ label: "IP cards", href: LIB.cards() }, { label: name }]}
      meta=${html`
        <span class="mono dd-id">${c.id}</span>
        <${OriginBadge} origin=${origin} />
        ${calibrations.length ? html`<${Badge} variant="outline" size="sm" icon="gauge" title=${calText}>${anySynthetic ? "Calibrated · synthetic" : "Calibrated"}</${Badge}>` : null}
        <${ScopeNote} scope=${scope} />
      `}
      actions=${html`
        <${Button} variant="ghost" icon="file-text" onClick=${() => setDialog("sheet")}>Request sheet</${Button}>
        <${Button} icon="pencil" onClick=${() => guard(WHY.card, () => navigate(LIB.editCard(c.id)))}>${origin === "user" ? "Edit" : "Adjust"}</${Button}>
        <${Menu} items=${menu} label="More actions" variant="secondary" size="md" />
      `}
    />
    <${Loading} loading=${loading}>
      <div class="stat-grid dd-stats-4">
        <${Stat} label="Kind" value=${classLabel(c.pe_class)} title=${FAMILY_LABEL[c.family] || c.family} />
        <${Stat} label="Type" value=${cardTypeLabel(c.card_type)} title=${c.partner && c.partner.value ? String(c.partner.value) : undefined} />
        <${Stat} label="Values" value=${fmtInt(total || fields.length)} />
        <${Stat} label="Assumed" value=${isNum(weak) ? fmtPct(weak, 0) : DASH} title="Share of the values that are assumptions or estimates" />
      </div>

      <${Section}
        title=${html`Values<${InfoTip} text=${scope.isBase ? "Every value with its source. Numbers can be changed in a study's data." : "Every value with its source. Click the pencil to change a number in this study's data."} />`}
      >
        <${Toolbar}>
          <${SearchInput} value=${query} onChange=${setQuery} placeholder="Search values" ariaLabel="Search values" class="dd-search" />
          <${Segmented}
            size="sm"
            value=${sort}
            onChange=${setSort}
            ariaLabel="Order"
            options=${[{ value: "field", label: "By field" }, { value: "weakest", label: "Weakest first" }]}
          />
          <span class="dd-count">${rows.length === fields.length ? plural(fields.length, "value") : `${fmtInt(rows.length)} of ${fmtInt(fields.length)}`}</span>
        </${Toolbar}>
        <${Table} columns=${columns} rows=${rows} rowKey="key" ariaLabel=${`Values of ${name}`} empty="No value matches." />
      </${Section}>

      <div class="dd-more mt-24">
        <${Details} summary="About this card">
          <div class="stack gap-12">
            ${description ? html`<p class="small">${description}</p>` : null}
            <${KeyValue}
              dense
              items=${[
                ["Kind", `${classLabel(c.pe_class)} · ${FAMILY_LABEL[c.family] || c.family}`],
                ["Cost model", model ? classLabel(model) : vocab ? html`<span class="muted">No model evaluates this kind of card</span>` : null],
                ["Type", cardTypeLabel(c.card_type)],
                c.partner ? ["Partner", html`<${QVal} q=${c.partner} />`] : null,
                ["Integration", listOf(c.integration, true) || html`<span class="muted">Not given</span>`],
                ["Interfaces", listOf(c.interfaces) || html`<span class="muted">None given</span>`],
                c.precisions ? ["Precisions", listOf(c.precisions)] : null,
                (c.functions || []).length ? ["Functions", (c.functions || []).map((f) => f.function.replace(/_/g, " ")).join(", ")] : null,
                c.safety ? ["Safety schemes", listOf(c.safety.schemes) || html`<span class="muted">None given</span>`] : null,
                ["Calibrated", calibrations.length ? calText : html`<span class="muted">No</span>`],
                trust ? ["Trust", html`<${TrustChip} trust=${trust} />`] : null,
              ]}
            />
          </div>
        </${Details}>
        <${Details} summary="Where its values come from" meta=${total ? plural(total, "value") : null}>
          <div class="stack gap-16">
            <div class="dd-source-bars">
              ${SOURCES.filter((src) => counts[src]).map(
                (src) => html`<div class="dd-source-row" key=${src}>
                  <span class="row gap-6"><${ProvBadge} source=${src} />${sourceWord[src]}</span>
                  <span class="dd-share-bar is-wide" aria-hidden="true"><span style=${`width:${Math.round((counts[src] / (total || 1)) * 100)}%`}></span></span>
                  <span class="num">${fmtInt(counts[src])}</span>
                </div>`,
              )}
            </div>
            ${weakest.length
              ? html`<div class="stack gap-6">
                  <span class="small muted">Weakest important values</span>
                  <div class="dd-chips">${weakest.map((w) => html`<${Badge} key=${w} variant="subtle" size="sm" title=${w}>${fieldLabel(w, c)}</${Badge}>`)}</div>
                </div>`
              : null}
          </div>
        </${Details}>
      </div>
    </${Loading}>
    <${RequestSheetDialog} open=${dialog === "sheet"} id=${c.id} name=${name} onClose=${() => setDialog(null)} />
    <${RemoveDialog}
      open=${dialog === "remove"}
      kind="pe_card"
      id=${c.id}
      name=${name}
      onClose=${() => setDialog(null)}
      onDone=${() => {
        onGone();
        setDialog(null);
        navigate(LIB.cards());
      }}
    />`;
}
