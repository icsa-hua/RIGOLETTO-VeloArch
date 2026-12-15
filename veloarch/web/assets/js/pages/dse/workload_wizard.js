// Library › Workloads › New / Edit: describe a workload by hand (network layers and/or other work items), adjust an
// existing one in the study data, or start from a copy. The wizard only collects inputs: the exploration engine
// validates the draft as it changes, stamps its sources and characterises it (live check on the right).
// Routes: #/library/workloads/new[?mode=copy&from=<id>] and #/library/workloads/<id>/edit.
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { air, downloadBlob, withScenario } from "../../lib/api.js";
import { fmtBytes, fmtInt, fmtNum, isNum, plural } from "../../lib/format.js";
import { navigate } from "../../lib/router.js";
import { useApp } from "../../lib/store.js";
import { TrustChip } from "../../lib/airchitec.js";
import {
  Button,
  Callout,
  Checkbox,
  EmptyState,
  ErrorPanel,
  Field,
  IconButton,
  Input,
  KeyValue,
  Loading,
  Menu,
  NumberInput,
  PageHeader,
  RadioGroup,
  Select,
  Textarea,
  icon,
  toast,
} from "../../lib/components.js";
import { LIB, ScopeNote, WHY, engineText, errorText, fmtAI, fmtCount, fmtMacRate, unitText, useScope, useUseCases, useWrite } from "./data_common.js";
import { ID_RX, idProblem, slugId } from "./data_workload_parts.js";
import {
  Advanced,
  FactField,
  FootStatus,
  ListInput,
  LiveCheck,
  QField,
  S0,
  SourceControl,
  WizardLayout,
  WzItem,
  WzSection,
  scrollToLive,
  tipLabel,
  useDraft,
  useLiveCheck,
} from "./wizard_common.js";

const enc = encodeURIComponent;
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

const STEPS = [
  { id: "identity", label: "Identity", intro: "What the workload is and how often it runs." },
  { id: "layers", label: "Network layers", intro: "The layers of a neural network in execution order. Skip for a workload of other work only." },
  { id: "items", label: "Other work", intro: "Crypto, network frames, safety functions, monitoring or numeric kernels. Optional." },
  { id: "assign", label: "Use case", intro: "Optional: assign the workload to a use case when it is saved; more later from the workload page." },
  { id: "review", label: "Review", intro: "Check the summary, then save the workload in the study data." },
];

// Words for the shape fields of the engine's vocabulary (the engine's names stay visible in brackets).
const SHAPE_WORDS = {
  conv: { H: "Input height", W: "Input width", C: "Input channels", K: "Output channels", R: "Kernel height", S: "Kernel width" },
  pool: { H: "Input height", W: "Input width", C: "Channels", R: "Window height", S: "Window width" },
  matmul: { M: "Rows", K: "Inner size", N: "Columns", batch: "Batch", rhs_constant: "Weights are constant" },
  attention: { heads: "Heads", seq_q: "Query length", seq_kv: "Key/value length", head_dim: "Head size" },
  tensor: { dims: "Dimensions", function: "Function", operand_elems: "Operand sizes", params: "Learned parameters" },
};
const COMMON_WORDS = { stride: "Stride", padding: "Padding", dilation: "Dilation", groups: "Groups", bias: "Bias" };
const ITEM_WORDS = {
  algorithm: "Algorithm",
  operation: "Operation",
  security_level: "Security level",
  rate: "Rate",
  message_size: "Message size",
  deadline: "Deadline",
  phase: "Phase",
  protocol: "Protocol",
  frame_size: "Frame size",
  rate_per_channel: "Rate per channel",
  channels: "Channels",
  encoding: "Encoding",
  function: "Function",
  required_asil: "Required ASIL",
  ftti: "Fault-tolerant time interval",
  redundancy_scheme: "Redundancy scheme",
  monitor: "Monitor",
  event_rate: "Event rate",
  trace_bandwidth: "Trace bandwidth",
  kernel: "Kernel",
  dims: "Sizes",
  precision: "Precision",
};
const word = (name) => ITEM_WORDS[name] || String(name).replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const shapeLabel = (kind, name) => {
  const w = (SHAPE_WORDS[kind] && SHAPE_WORDS[kind][name]) || COMMON_WORDS[name];
  if (!w) return name;
  return w.toLowerCase() === String(name).toLowerCase() ? w : `${w} (${name})`;
};
const opLabel = (op) => String(op).replace(/_/g, " ");
/** The engine's help text without schema and register remarks, as a sentence. */
const helpText = (s) => {
  const t = engineText(String(s || "")).replace(/\s*\((?:schema|MODELS)[^)]*\)/g, "").replace(/;?\s*schema \d+(?:\.\d+)*(?:,\s*D-\d+)?/g, "").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : null;
};

let vocabCache = null;
function useVocab() {
  const [state, setState] = useState({ vocab: vocabCache, error: null, attempt: 0 });
  useEffect(() => {
    if (vocabCache) return undefined;
    let alive = true;
    air.get("/api/vocab").then(
      (v) => {
        vocabCache = v;
        if (alive) setState((s) => ({ ...s, vocab: v, error: null }));
      },
      (err) => alive && setState((s) => ({ ...s, error: err })),
    );
    return () => {
      alive = false;
    };
  }, [state.attempt]);
  return [state.vocab, state.error, () => setState((s) => ({ ...s, error: null, attempt: s.attempt + 1 }))];
}

// ------------------------------------------------------------------------------------------------ the document
const isEmpty = (v) => v === null || v === undefined || v === "";
const emptyLeaf = (x) => x && typeof x === "object" && !Array.isArray(x) && "source" in x && "value" in x && isEmpty(x.value);

function pruneObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null || v === "") continue;
    if (emptyLeaf(v)) continue;
    out[k] = v;
  }
  return out;
}

function shapeKindOf(vocab, op) {
  const found = vocab.ops.find((o) => o.op === op);
  return found ? found.shape : null;
}

/** The draft as the document the engine receives. Blank fields are left out; the engine validates the rest. */
function toDocument(draft, vocab, schemaVersion) {
  const d = clone(draft.doc);
  const doc = pruneObject({
    ...d,
    kind: "workload",
    schema_version: schemaVersion || d.schema_version,
    id: (d.id || "").trim(),
    name: (d.name || "").trim(),
    description: (d.description || "").trim(),
  });
  doc.description = (d.description || "").trim();
  doc.provenance = { source: (d.provenance && d.provenance.source) || "assumption", ref: (d.provenance && d.provenance.ref) || "" };
  const kinds = new Set(vocab.ops.map((o) => o.shape));
  doc.layers = (d.layers || []).map((L) => {
    const kind = shapeKindOf(vocab, L.op);
    const out = {};
    for (const [k, v] of Object.entries(L)) {
      if (kinds.has(k) && k !== kind) continue; // a shape of another operation
      out[k] = v;
    }
    if (kind) out[kind] = pruneObject(L[kind] || {});
    if (out.repeat === null || out.repeat === undefined || out.repeat === "") delete out.repeat;
    if (!Array.isArray(out.inputs)) delete out.inputs;
    return pruneObject(out);
  });
  doc.work_items = (d.work_items || []).map((it) => {
    const out = pruneObject(it);
    if (out.dims && typeof out.dims === "object") out.dims = pruneObject(out.dims);
    out.description = it.description || "";
    return out;
  });
  return doc;
}

const freshDoc = () => ({ kind: "workload", id: "", name: "", description: "", provenance: S0(), layers: [], work_items: [] });

function nextId(list, prefix, pad) {
  const ids = new Set(list.map((x) => x.id));
  let n = list.length + 1;
  const make = (k) => `${prefix}${pad ? String(k).padStart(2, "0") : k}`;
  while (ids.has(make(n))) n += 1;
  return make(n);
}

// ------------------------------------------------------------------------------------------------ page
export default function WorkloadWizardPage({ params, query }) {
  const editId = params && params.id ? params.id : null;
  const from = !editId && query.get("mode") === "copy" ? query.get("from") : null;
  const mode = editId ? "replace" : from ? "copy" : "create";
  return html`<${Wizard} key=${`${mode}:${editId || from || ""}`} mode=${mode} editId=${editId} from=${from} />`;
}

function Wizard({ mode, editId, from }) {
  const scope = useScope();
  const { info } = useApp();
  const schemaVersion = info && info.airchitec ? info.airchitec.schema_version : null;
  const [vocab, vocabError, retryVocab] = useVocab();
  const ucs = useUseCases();
  const write = useWrite();
  const srcId = editId || from;
  const draftKey = `veloarch.draft.workload.${mode}.${srcId || "new"}`;
  const [draft, setDraft, clearDraft, restored, replaceDraft] = useDraft(draftKey, null);
  const [source, setSource] = useState({ doc: null, error: null, loading: !!srcId, attempt: 0 });
  const [step, setStep] = useState("identity");
  const [open, setOpen] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [savedId, setSavedId] = useState(null);
  const [staleHidden, setStaleHidden] = useState(false);

  // the saved document behind an edit or a copy
  useEffect(() => {
    if (!srcId) return undefined;
    let alive = true;
    setSource((s) => ({ ...s, loading: true, error: null }));
    air.get(withScenario(`/api/workloads/${enc(srcId)}`, scope.scenario)).then(
      (r) => alive && setSource((s) => ({ ...s, doc: r.workload, loading: false })),
      (err) => alive && setSource((s) => ({ ...s, error: err, loading: false })),
    );
    return () => {
      alive = false;
    };
  }, [srcId, source.attempt]);

  const startFrom = (doc) => {
    if (!doc) return { doc: freshDoc(), defaultPrecision: "int8", assign: { uc: "", role: "primary", rate: null }, idEdited: false };
    const copy = clone(doc);
    if (mode === "copy") {
      copy.id = `${doc.id}_copy`;
      copy.name = `${doc.name || doc.id} (copy)`;
    }
    const firstPrecision = (copy.layers || []).map((l) => l.precision && l.precision.value).find(Boolean);
    return { doc: copy, defaultPrecision: firstPrecision || "int8", assign: { uc: "", role: "primary", rate: null }, idEdited: mode !== "create" };
  };

  useEffect(() => {
    if (draft) return;
    if (mode === "create") replaceDraft(startFrom(null));
    else if (source.doc) replaceDraft(startFrom(source.doc));
  }, [draft, source.doc]);

  const ready = !!(vocab && draft);
  const document = useMemo(() => (ready ? toDocument(draft, vocab, schemaVersion) : null), [ready && JSON.stringify(draft.doc), vocab, schemaVersion]);
  const docKey = document && (document.id || document.name) ? JSON.stringify([document, scope.scenario]) : null;
  const apiMode = mode;
  const live = useLiveCheck(
    () => air.post(`/api/scenarios/${enc(scope.scenario)}/docs/validate`, { document, mode: apiMode, copied_from: from || null }),
    docKey,
    450,
  );
  const res = live.res;

  if (vocabError) return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} />
    <${ErrorPanel} title="The wizard could not start" error=${vocabError} onRetry=${retryVocab} />`;
  if (source.error && !draft) {
    return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} />
      ${source.error.status === 404
        ? html`<${EmptyState}
            icon="layers"
            title="This workload is not in this data scope"
            description="It may have been removed, or it exists only in another study's data."
            action=${html`<${Button} href=${LIB.workloads()} icon="arrow-left">All workloads</${Button}>`}
          />`
        : html`<${ErrorPanel} title="The workload could not be loaded" error=${source.error} onRetry=${() => setSource((s) => ({ ...s, attempt: s.attempt + 1 }))} />`}`;
  }
  if (!ready) return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} /><${Loading} label="Preparing the wizard…" />`;

  const doc = draft.doc;
  const setDoc = (patch) => setDraft((d) => ({ ...d, doc: { ...d.doc, ...(typeof patch === "function" ? patch(d.doc) : patch) } }));
  const setLayers = (fn) => setDoc((d) => ({ layers: fn(d.layers || []) }));
  const setItems = (fn) => setDoc((d) => ({ work_items: fn(d.work_items || []) }));
  const toggle = (key, on) => setOpen((o) => ({ ...o, [key]: on === undefined ? !o[key] : on }));

  const layers = doc.layers || [];
  const items = doc.work_items || [];
  const charLayers = (res && res.characterisation && res.characterisation.layers) || [];
  const charItems = (res && res.characterisation && res.characterisation.work_items) || [];
  const idBad = idProblem((doc.id || "").trim(), "id");
  const steps = STEPS.map((s) => ({
    ...s,
    done:
      s.id === "identity" ? !!(doc.name && doc.id && !idBad) : s.id === "layers" ? layers.length > 0 : s.id === "items" ? items.length > 0 : s.id === "assign" ? !!draft.assign.uc : false,
  }));
  const index = STEPS.findIndex((s) => s.id === step);
  const current = STEPS[index];
  const canSave = !!(res && res.ok && !live.busy && !idBad);
  const wName = doc.name || doc.id || "the workload";

  const cancel = () => navigate(mode === "replace" ? LIB.workload(editId) : LIB.workloads());
  const discard = () => {
    clearDraft();
    replaceDraft(null);
    setStaleHidden(true);
    if (srcId) setSource((s) => ({ ...s, doc: null, attempt: s.attempt + 1 }));
  };

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      let id = savedId;
      if (!id) {
        const r = await write("/docs", { document, mode: apiMode, copied_from: from || null }, { reason: WHY.workload });
        if (r === null) return;
        id = r.document.id;
        setSavedId(id);
      }
      if (draft.assign.uc) {
        try {
          const a = await write(
            "/assign",
            { uc: draft.assign.uc, workload: id, role: draft.assign.role, rate: draft.assign.rate, deadline_ms: null },
            { reason: WHY.assign },
          );
          if (a === null) return;
        } catch (err) {
          clearDraft();
          setSaveError(
            new Error(`The workload is saved, but it could not be assigned to ${ucs.name(draft.assign.uc)}: ${errorText(err)} Try again, or assign it from the workload page.`),
          );
          return;
        }
      }
      clearDraft();
      toast.success(mode === "replace" ? `“${wName}” saved.` : `“${wName}” added to the study data.`);
      navigate(LIB.workload(id));
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${cancel}>Cancel</${Button}>
    <${Button} variant="secondary" icon="arrow-left" disabled=${index <= 0} onClick=${() => setStep(STEPS[index - 1].id)}>Back</${Button}>
    ${index < STEPS.length - 1
      ? html`<${Button} variant="primary" iconRight="arrow-right" onClick=${() => setStep(STEPS[index + 1].id)}>Next</${Button}>`
      : html`<${Button} variant="primary" icon="check" loading=${saving} disabled=${!canSave && !savedId} onClick=${save}>
          ${savedId ? "Assign again" : scope.isBase ? "Save in a study…" : "Save"}
        </${Button}>`}
  `;

  const panel = html`<${LiveCheck} res=${docKey ? res : null} busy=${live.busy} idle="Give the workload a name to start the check.">
    ${res && res.characterisation ? html`<${Characterisation} c=${res.characterisation} />` : null}
  </${LiveCheck}>`;

  return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} name=${source.doc ? source.doc.name : null} />
    ${saveError
      ? html`<${Callout} kind="error" class="mb-16" title=${savedId ? "Saved, but not assigned" : "The workload was not saved"}>${errorText(saveError)}</${Callout}>`
      : restored && mode !== "create" && !staleHidden
        ? html`<${Callout}
            kind="warning"
            class="mb-16"
            title="Unsaved draft from an earlier visit"
            actions=${html`<${Button} size="sm" icon="rotate-ccw" onClick=${discard}>Discard draft</${Button}>`}
          />`
        : scope.isBase
          ? html`<${Callout} kind="info" class="mb-16" title="Base data is read-only: saving asks for a study" />`
          : null}
    <${WizardLayout}
      steps=${steps}
      step=${step}
      onStep=${setStep}
      title=${current.label}
      intro=${current.intro}
      panel=${panel}
      footer=${footer}
      status=${html`<${FootStatus} res=${res} busy=${live.busy} onShow=${scrollToLive} />`}
    >
      ${step === "identity" ? html`<${IdentityStep} draft=${draft} setDraft=${setDraft} setDoc=${setDoc} mode=${mode} vocab=${vocab} />` : null}
      ${step === "layers"
        ? html`<${LayersStep} layers=${layers} setLayers=${setLayers} vocab=${vocab} draft=${draft} open=${open} toggle=${toggle} charLayers=${charLayers} />`
        : null}
      ${step === "items"
        ? html`<${ItemsStep} items=${items} setItems=${setItems} vocab=${vocab} open=${open} toggle=${toggle} charItems=${charItems} />`
        : null}
      ${step === "assign" ? html`<${AssignStep} draft=${draft} setDraft=${setDraft} ucs=${ucs} doc=${doc} />` : null}
      ${step === "review"
        ? html`<${ReviewStep} draft=${draft} document=${document} res=${res} busy=${live.busy} mode=${mode} from=${from} scope=${scope} ucs=${ucs} />`
        : null}
    </${WizardLayout}>`;
}

function Header({ mode, srcId, scope, name }) {
  const title = mode === "replace" ? `Edit ${name || srcId}` : mode === "copy" ? `Copy of ${name || srcId}` : "New workload";
  const crumbs = [{ label: "Workloads", href: LIB.workloads() }];
  if (mode === "replace") crumbs.push({ label: name || srcId, href: LIB.workload(srcId) }, { label: "Edit" });
  else crumbs.push({ label: mode === "copy" ? "Copy" : "New workload" });
  return html`<${PageHeader}
    title=${title}
    breadcrumb=${crumbs}
  />`;
}

// ------------------------------------------------------------------------------------------------ live panel
function Characterisation({ c }) {
  const t = c.totals || {};
  return html`<div class="stack gap-10">
    <div class="wz-section-title">Per inference</div>
    <${KeyValue}
      dense
      items=${[
        ["Network layers", fmtInt((c.layers || []).length)],
        ["Work items", fmtInt((c.work_items || []).length)],
        ["MACs", isNum(t.macs) ? fmtCount(t.macs) : null],
        ["Weights", isNum(t.weight_bytes) ? fmtBytes(t.weight_bytes) : null],
        ["Activations", isNum(t.act_in_bytes) ? `${fmtBytes(t.act_in_bytes)} in, ${fmtBytes(t.act_out_bytes)} out` : null],
        isNum(t.arithmetic_intensity) ? ["Intensity", fmtAI(t.arithmetic_intensity)] : null,
        isNum(t.macs_per_second) ? ["MAC rate", fmtMacRate(t.macs_per_second)] : null,
        isNum(t.work_item_macs_per_second) && t.work_item_macs_per_second ? ["Other work", `${fmtCount(t.work_item_macs_per_second)} MAC/s`] : null,
        isNum(t.work_item_bytes_per_second) ? ["Traffic", `${fmtBytes(t.work_item_bytes_per_second)}/s`] : null,
      ]}
    />
    <${TrustChip} trust=${c.trust} />
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 1
function IdentityStep({ draft, setDraft, setDoc, mode, vocab }) {
  const doc = draft.doc;
  const idErr = doc.id ? idProblem(doc.id.trim(), "id") : null;
  return html`
    <${WzSection}>
      <div class="wz-grid-2">
        <${Field} label="Name" required>
          <${Input}
            value=${doc.name || ""}
            placeholder="e.g. Lane detection network"
            onChange=${(v) =>
              setDraft((d) => ({
                ...d,
                doc: { ...d.doc, name: v, id: mode === "create" && !d.idEdited ? slugId(v) : d.doc.id },
              }))}
          />
        </${Field}>
        <${QField}
          label="Rate"
          hint="An AI workload needs a rate to be explored: give it here, or in each use case that runs it."
          q=${doc.rate || null}
          units=${["1/s"]}
          min=${0}
          placeholder="e.g. 30"
          sources=${vocab.sources}
          onChange=${(q) => setDoc({ rate: q })}
        />
      </div>
      <${Advanced} open=${!!idErr}>
        <div class="wz-grid-2">
          <${Field} label=${tipLabel("Id", mode === "replace" ? "The id of a saved workload cannot change." : "Letters, digits, “_”, “.” and “-”.")} required error=${idErr}>
            <${Input}
              value=${doc.id || ""}
              mono
              disabled=${mode === "replace"}
              placeholder="wl_lane_detection"
              autocomplete="off"
              spellcheck="false"
              onChange=${(v) => setDraft((d) => ({ ...d, idEdited: true, doc: { ...d.doc, id: v } }))}
            />
          </${Field}>
          <${Field} label=${tipLabel("Origin", "Until a use-case owner confirms it, a workload is a hypothesis.")}>
            <${SourceControl} value=${doc.provenance || S0()} sources=${vocab.sources} label="Origin" onChange=${(p) => setDoc({ provenance: p })} />
          </${Field}>
        </div>
        <${Field} label="Description">
          <${Textarea} value=${doc.description || ""} rows=${2} placeholder="What it does and where the numbers come from" onChange=${(v) => setDoc({ description: v })} />
        </${Field}>
        <div class="wz-grid-3">
          <${QField} label="Deadline" q=${doc.deadline || null} units=${["ms"]} min=${0} sources=${vocab.sources} onChange=${(q) => setDoc({ deadline: q })} />
          <${Field} label=${tipLabel("Batch", "Inputs per inference. Empty: 1.")}>
            <${NumberInput} value=${doc.batch ?? null} integer min=${1} placeholder="1" onChange=${(v) => setDoc({ batch: v })} />
          </${Field}>
          <${Field} label=${tipLabel("Precision of new layers", "Each layer can still have its own.")}>
            <${Select}
              value=${draft.defaultPrecision}
              options=${vocab.precisions.map((p) => ({ value: p, label: p }))}
              onChange=${(v) => setDraft((d) => ({ ...d, defaultPrecision: v }))}
            />
          </${Field}>
        </div>
      </${Advanced}>
    </${WzSection}>`;
}

// ------------------------------------------------------------------------------------------------ step 2
function shapeSummary(L, kind) {
  const s = (kind && L[kind]) || {};
  const keys = { conv: ["H", "W", "C", "K", "R", "S"], pool: ["H", "W", "C", "R", "S"], matmul: ["M", "K", "N"], attention: ["heads", "seq_q", "seq_kv", "head_dim"], tensor: ["dims"] }[kind] || [];
  return keys
    .filter((k) => s[k] !== undefined && s[k] !== null && s[k] !== "")
    .map((k) => `${k} ${Array.isArray(s[k]) ? s[k].join("×") : s[k]}`)
    .join(" · ");
}

function ShapeField({ f, kind, value, onChange }) {
  const label = shapeLabel(kind, f.name);
  const hint = f.help ? helpText(f.help) : null;
  if (f.kind === "bool") {
    return html`<div class="field wz-q"><span class="field-label">${label}</span>
      <${Checkbox} checked=${value ?? f.default ?? false} label=${value ?? f.default ? "Yes" : "No"} onChange=${(v) => onChange(v)} />
    </div>`;
  }
  if (f.kind === "padding") {
    const explicit = typeof value === "number";
    const choice = explicit ? "__n__" : value ?? "";
    return html`<${Field} label=${tipLabel(label, hint)}>
      <div class="wz-q-row">
        <${Select}
          value=${choice}
          options=${[{ value: "", label: `Default (${f.default ?? "same"})` }, ...f.options.map((o) => ({ value: o, label: o })), { value: "__n__", label: "Explicit…" }]}
          onChange=${(v) => onChange(v === "__n__" ? 0 : v === "" ? undefined : v)}
        />
        ${explicit ? html`<${NumberInput} value=${value} integer min=${0} onChange=${(v) => onChange(v === null ? undefined : v)} />` : null}
      </div>
    </${Field}>`;
  }
  if (f.kind === "choice") {
    return html`<${Field} label=${tipLabel(label, hint)}>
      <${Select} value=${value ?? ""} options=${[{ value: "", label: "Default" }, ...(f.options || []).map((o) => ({ value: o, label: o }))]} onChange=${(v) => onChange(v || undefined)} />
    </${Field}>`;
  }
  if (f.kind === "list") {
    return html`<${Field} label=${tipLabel(label, hint || "Comma-separated, e.g. 64, 56, 56.")} required=${f.required}>
      <${ListInput} value=${value} numeric onChange=${(v) => onChange(v || undefined)} placeholder="64, 56, 56" />
    </${Field}>`;
  }
  if (f.kind === "text") {
    return html`<${Field} label=${tipLabel(label, hint)}>
      <${Input} value=${value ?? ""} onChange=${(v) => onChange(v || undefined)} />
    </${Field}>`;
  }
  return html`<${Field} label=${tipLabel(label, hint)} required=${f.required}>
    <${NumberInput} value=${value ?? null} integer min=${f.name === "padding" ? 0 : 1} placeholder=${f.default !== undefined ? String(f.default) : ""} onChange=${(v) => onChange(v === null ? undefined : v)} />
  </${Field}>`;
}

function LayersStep({ layers, setLayers, vocab, draft, open, toggle, charLayers }) {
  const add = () => {
    const id = nextId(layers, "L", true);
    setLayers((ls) => [...ls, { id, op: "conv2d", conv: {}, precision: { value: draft.defaultPrecision, source: "assumption", ref: "" }, repeat: 1 }]);
    toggle(`L:${layers.length}`, true);
  };
  const update = (i, patch) => setLayers((ls) => ls.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const move = (i, by) =>
    setLayers((ls) => {
      const j = i + by;
      if (j < 0 || j >= ls.length) return ls;
      const next = [...ls];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const duplicate = (i) =>
    setLayers((ls) => {
      const copy = clone(ls[i]);
      copy.id = nextId(ls, `${ls[i].id}_`, false);
      delete copy.source_node;
      return [...ls.slice(0, i + 1), copy, ...ls.slice(i + 1)];
    });
  const remove = (i) => setLayers((ls) => ls.filter((_, k) => k !== i));
  const macsOf = (L) => {
    const c = charLayers.find((x) => x.layer_id === L.id);
    return c && isNum(c.total_macs) ? `${fmtCount(c.total_macs)} MACs` : null;
  };
  return html`<${WzSection}
      title=${layers.length ? plural(layers.length, "layer") : "No layers yet"}
      description="Shapes are structural facts of the model and carry no source; each layer's precision does."
      actions=${html`<${Button} size="sm" icon="plus" onClick=${add}>Add layer</${Button}>`}
    >
      ${layers.length
        ? html`<div class="wz-items">
            ${layers.map((L, i) => {
              const kind = shapeKindOf(vocab, L.op);
              const fields = vocab.shapes[kind] || [];
              const key = `L:${i}`;
              const summary = [opLabel(L.op), shapeSummary(L, kind), macsOf(L)].filter(Boolean).join(" · ");
              return html`<${WzItem}
                key=${key}
                index=${i + 1}
                title=${L.id || "Unnamed layer"}
                summary=${summary}
                open=${!!open[key]}
                invalid=${!L.id || !ID_RX.test(L.id)}
                onToggle=${() => toggle(key)}
                actions=${html`
                  <${IconButton} icon="arrow-up" size="sm" label="Move up" disabled=${i === 0} onClick=${() => move(i, -1)} />
                  <${IconButton} icon="arrow-down" size="sm" label="Move down" disabled=${i === layers.length - 1} onClick=${() => move(i, 1)} />
                  <${Menu}
                    label=${`More for layer ${L.id}`}
                    items=${[
                      { label: "Duplicate", icon: icon("copy"), onClick: () => duplicate(i) },
                      { label: "Remove", icon: icon("trash-2"), danger: true, onClick: () => remove(i) },
                    ]}
                  />
                `}
              >
                <div class="wz-grid-3">
                  <${Field} label="Id" required error=${L.id && !ID_RX.test(L.id) ? "Letters, digits, “_”, “.”, “-”." : !L.id ? "Enter an id." : null}>
                    <${Input} value=${L.id || ""} mono onChange=${(v) => update(i, { id: v })} />
                  </${Field}>
                  <${Field} label="Operation">
                    <${Select}
                      value=${L.op}
                      options=${vocab.ops.map((o) => ({ value: o.op, label: opLabel(o.op) }))}
                      onChange=${(op) => {
                        const nextKind = shapeKindOf(vocab, op);
                        const patch = { op };
                        if (nextKind !== kind) {
                          patch[nextKind] = {};
                          if (kind) patch[kind] = undefined;
                        }
                        update(i, patch);
                      }}
                    />
                  </${Field}>
                  <${Field} label="Precision">
                    <${Select}
                      value=${(L.precision && L.precision.value) || ""}
                      options=${vocab.precisions.map((p) => ({ value: p, label: p }))}
                      onChange=${(v) => update(i, { precision: { ...(L.precision || S0()), value: v } })}
                    />
                  </${Field}>
                </div>
                <div class="wz-grid-4">
                  ${fields.map(
                    (f) => html`<${ShapeField}
                      key=${f.name}
                      f=${f}
                      kind=${kind}
                      value=${(L[kind] || {})[f.name]}
                      onChange=${(v) => update(i, { [kind]: { ...(L[kind] || {}), [f.name]: v } })}
                    />`,
                  )}
                </div>
                <${Advanced}>
                  <div class="wz-grid-3">
                    <${Field} label=${tipLabel("Repeat", "Identical copies in a row.")}>
                      <${NumberInput} value=${L.repeat ?? null} integer min=${1} placeholder="1" onChange=${(v) => update(i, { repeat: v })} />
                    </${Field}>
                    <${Field} label=${tipLabel("Reads from", "Earlier layers this one reads, comma-separated. Empty: the layer before.")}>
                      <${ListInput} value=${L.inputs} placeholder="previous layer" onChange=${(v) => update(i, { inputs: v || undefined })} />
                    </${Field}>
                    <${Field} label="Source of the precision">
                      <${SourceControl} value=${L.precision || S0()} sources=${vocab.sources} label="Precision" onChange=${(s) => update(i, { precision: { ...(L.precision || S0()), ...s } })} />
                    </${Field}>
                  </div>
                </${Advanced}>
              </${WzItem}>`;
            })}
          </div>`
        : html`<${EmptyState}
            compact
            icon="layers"
            title="No network layers"
            action=${html`<${Button} icon="plus" onClick=${add}>Add layer</${Button}>`}
          />`}
    </${WzSection}>`;
}

// ------------------------------------------------------------------------------------------------ step 3
function itemSummary(it, vocab) {
  const spec = vocab.work_items[it.type];
  const main = ["algorithm", "protocol", "function", "monitor", "kernel"].map((k) => it[k]).find(Boolean);
  const mainText = main ? (typeof main === "object" ? main.value : main) : null;
  const rate = it.rate && isNum(it.rate.value) ? `${fmtNum(it.rate.value)} ${unitText(it.rate.unit)}` : null;
  return [spec ? spec.label : it.type, mainText, rate].filter(Boolean).join(" · ");
}

function ItemField({ f, it, vocab, onChange }) {
  const label = word(f.name);
  const hint = f.help ? helpText(f.help) : null;
  const v = it[f.name];
  if (f.kind === "quantity") {
    return html`<${QField} label=${label} hint=${hint} q=${v || null} units=${f.units || [""]} required=${f.required} min=${0} sources=${vocab.sources} onChange=${(q) => onChange(q)} />`;
  }
  if (f.kind === "fact") {
    const options = f.options || (f.name === "kernel" ? vocab.numeric_kernels : f.name === "precision" ? vocab.precisions : null);
    return html`<${FactField} label=${label} hint=${hint} f=${v || null} options=${options} required=${f.required} sources=${vocab.sources} onChange=${(x) => onChange(x)} />`;
  }
  if (f.kind === "choice") {
    return html`<${Field} label=${tipLabel(label, hint)} required=${f.required}>
      <${Select} value=${v ?? ""} placeholder="Choose…" options=${(f.options || []).map((o) => ({ value: o, label: o.replace(/_/g, " ") }))} onChange=${(x) => onChange(x || undefined)} />
    </${Field}>`;
  }
  if (f.kind === "map") {
    const kernel = it.kernel && it.kernel.value;
    const names = it.type === "numeric_kernel" ? vocab.numeric_kernel_dims[kernel] || [] : Object.keys(v || {});
    if (!names.length) {
      return html`<${Field} label=${tipLabel(label, "Choose the kernel first: its sizes appear here.")} required=${f.required}>
        <${Input} value="" disabled placeholder="—" />
      </${Field}>`;
    }
    return html`<div class="field wz-q">
      <span class="field-label">${label}${f.required ? html`<span class="field-req" aria-hidden="true">*</span>` : null}</span>
      <div class="wz-q-row">
        ${names.map(
          (n) => html`<${NumberInput}
            key=${n}
            value=${(v || {})[n] ?? null}
            integer
            min=${1}
            unit=${n}
            aria-label=${`${label}: ${n}`}
            onChange=${(x) => onChange({ ...(v || {}), [n]: x === null ? undefined : x })}
          />`,
        )}
      </div>
    </div>`;
  }
  return html`<${Field} label=${tipLabel(label, hint)}>
    <${Input} value=${v ?? ""} onChange=${(x) => onChange(x || undefined)} />
  </${Field}>`;
}

function ItemsStep({ items, setItems, vocab, open, toggle }) {
  const types = Object.keys(vocab.work_items);
  const add = (type) => {
    setItems((list) => [...list, { id: nextId(list, "item", false), type, description: "" }]);
    toggle(`I:${items.length}`, true);
  };
  const update = (i, patch) => setItems((list) => list.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const remove = (i) => setItems((list) => list.filter((_, k) => k !== i));
  const addMenu = types.map((t) => ({ label: vocab.work_items[t].label.replace(/^\w/, (c) => c.toUpperCase()), onClick: () => add(t) }));
  return html`<${WzSection}
    title=${items.length ? plural(items.length, "work item") : "No work items yet"}
    description="Rates, sizes and deadlines carry a source each."
    actions=${html`<${Menu}
      items=${addMenu}
      label="Add a work item"
      trigger=${(props) => html`<${Button} size="sm" icon="plus" iconRight="chevron-down" ...${props}>Add item</${Button}>`}
    />`}
  >
    ${items.length
      ? html`<div class="wz-items">
          ${items.map((it, i) => {
            const spec = vocab.work_items[it.type] || { fields: [], label: it.type };
            const key = `I:${i}`;
            const frames = it.type === "network_frames" && it.rate_per_channel && isNum(it.rate_per_channel.value) && it.channels && isNum(it.channels.value);
            return html`<${WzItem}
              key=${key}
              index=${i + 1}
              title=${it.id || "Unnamed item"}
              summary=${itemSummary(it, vocab)}
              open=${!!open[key]}
              invalid=${!it.id || !ID_RX.test(it.id)}
              onToggle=${() => toggle(key)}
              actions=${html`<${IconButton} icon="trash-2" size="sm" label=${`Remove ${it.id || "the item"}`} onClick=${() => remove(i)} />`}
            >
              <div class="wz-grid-2">
                <${Field} label="Id" required error=${it.id && !ID_RX.test(it.id) ? "Letters, digits, “_”, “.”, “-”." : !it.id ? "Enter an id." : null}>
                  <${Input} value=${it.id || ""} mono onChange=${(v) => update(i, { id: v })} />
                </${Field}>
                <${Field} label="Type">
                  <${Select}
                    value=${it.type}
                    options=${types.map((t) => ({ value: t, label: vocab.work_items[t].label.replace(/^\w/, (c) => c.toUpperCase()) }))}
                    onChange=${(t) => setItems((list) => list.map((x, k) => (k === i ? { id: x.id, type: t, description: x.description || "" } : x)))}
                  />
                </${Field}>
              </div>
              <div class="wz-grid-2">
                ${spec.fields.map(
                  (f) => html`<${ItemField}
                    key=${f.name}
                    f=${f}
                    it=${it}
                    vocab=${vocab}
                    onChange=${(v) => (f.name === "kernel" && (v && v.value) !== (it.kernel && it.kernel.value) ? update(i, { kernel: v, dims: {} }) : update(i, { [f.name]: v }))}
                  />`,
                )}
              </div>
              ${it.type === "network_frames"
                ? html`<p class="dd-note">
                    ${frames
                      ? `Total: ${fmtNum(it.rate_per_channel.value)} × ${fmtInt(it.channels.value)} = ${fmtNum(it.rate_per_channel.value * it.channels.value)} frames/s`
                      : "Total rate, or rate per channel × channels"}
                  </p>`
                : null}
              <${Advanced}>
                <${Field} label="Description">
                  <${Input} value=${it.description || ""} placeholder="Optional" onChange=${(v) => update(i, { description: v })} />
                </${Field}>
              </${Advanced}>
            </${WzItem}>`;
          })}
        </div>`
      : html`<${EmptyState}
          compact
          icon="cpu"
          title="No other work"
          action=${html`<${Menu}
            items=${addMenu}
            label="Add a work item"
            align="start"
            trigger=${(props) => html`<${Button} icon="plus" iconRight="chevron-down" ...${props}>Add item</${Button}>`}
          />`}
        />`}
  </${WzSection}>`;
}

// ------------------------------------------------------------------------------------------------ step 4
function AssignStep({ draft, setDraft, ucs, doc }) {
  const a = draft.assign;
  const set = (patch) => setDraft((d) => ({ ...d, assign: { ...d.assign, ...patch } }));
  const wRate = doc.rate && isNum(doc.rate.value) ? doc.rate : null;
  return html`<${WzSection}>
    <div class="wz-grid-2">
      <${Field} label="Use case">
        <${Select}
          value=${a.uc}
          options=${[{ value: "", label: "None for now" }, ...ucs.list.map((u) => ({ value: u.id, label: u.name }))]}
          onChange=${(v) => set({ uc: v })}
        />
      </${Field}>
      <${Field} label="Rate for this use case">
        <${NumberInput} value=${a.rate} min=${0} unit="per s" disabled=${!a.uc} placeholder=${wRate ? String(wRate.value) : "e.g. 30"} onChange=${(v) => set({ rate: v })} />
      </${Field}>
    </div>
    ${a.uc
      ? html`<${Field} label="Role">
          <${RadioGroup}
            inline
            value=${a.role}
            onChange=${(v) => set({ role: v })}
            options=${[
              { value: "primary", label: "Primary" },
              { value: "optional", label: "Optional" },
            ]}
            ariaLabel="Role"
          />
        </${Field}>`
      : null}
  </${WzSection}>`;
}

// ------------------------------------------------------------------------------------------------ step 5
function ReviewStep({ draft, document, res, busy, mode, from, scope, ucs }) {
  const doc = draft.doc;
  const ok = res && res.ok;
  const where = scope.isBase ? "A study you choose" : scope.studyName || scope.label;
  return html`<div class="stack gap-16 wz-review">
    ${busy
      ? html`<${Callout} kind="info" title="Checking the draft…" />`
      : ok
        ? html`<${Callout} kind="success" title="Ready to save" />`
        : html`<${Callout} kind="error" title="Not ready: see the live check" />`}
    <${KeyValue}
      items=${[
        ["Name", doc.name || null],
        ["Id", doc.id ? html`<span class="mono">${doc.id}</span>` : null],
        ["Network layers", fmtInt((doc.layers || []).length)],
        ["Work items", fmtInt((doc.work_items || []).length)],
        ["Rate", doc.rate && isNum(doc.rate.value) ? `${fmtNum(doc.rate.value)} per second` : "Not given"],
        ["Deadline", doc.deadline && isNum(doc.deadline.value) ? `${fmtNum(doc.deadline.value)} ms` : "Not given"],
        ["Assign to", draft.assign.uc ? `${ucs.name(draft.assign.uc)} (${draft.assign.role})` : "No use case"],
        ["Saved in", mode === "copy" ? `${where} (copy of ${from})` : where],
      ]}
    />
    <div class="row gap-8">
      <${Button} size="sm" variant="ghost" icon="download" onClick=${() => downloadBlob((res && res.document) || document, `${doc.id || "workload"}.json`)}>Download JSON</${Button}>
    </div>
  </div>`;
}
