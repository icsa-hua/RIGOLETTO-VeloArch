// Library › IP cards › New / Edit: add an IP card by hand (an AI or numeric accelerator, or a function unit), adjust a
// card in the study data, or start from a copy. The wizard collects inputs; the exploration engine validates the draft,
// stamps its sources and says what its cost models will do with the card (the Check step). A card the models cannot
// use is not saved. Routes: #/library/cards/new[?mode=copy&from=<id>] and #/library/cards/<id>/edit, and inside a
// study (step 4's "Your IP") #/study/<id>/ip/new and #/study/<id>/ip/<card>/edit: there the wizard speaks of
// "Your IP", hides the card type (a new card is the visitor's own: type partner, with their organisation) and returns
// to the Exploration step after saving or cancelling.
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { air, downloadBlob, withScenario } from "../../lib/api.js";
import { DASH, fmtNum, fmtPct, isNum, plural } from "../../lib/format.js";
import { navigate } from "../../lib/router.js";
import { useApp } from "../../lib/store.js";
import { useSession } from "../../lib/session.js";
import {
  Button,
  Callout,
  Details,
  Dialog,
  EmptyState,
  ErrorPanel,
  Field,
  Icon,
  IconButton,
  Input,
  KeyValue,
  Loading,
  PageHeader,
  Segmented,
  Select,
  Table,
  Textarea,
  Toggle,
  toast,
} from "../../lib/components.js";
import { FAMILY_LABEL, LIB, Markdown, ScopeNote, WHY, cardTypeLabel, classLabel, engineText, errorText, fmtExact, useCardVocab, useScope, useUseCases, useWrite } from "./data_common.js";
import { idProblem } from "./data_workload_parts.js";
import {
  Advanced,
  FactField,
  FootStatus,
  ListFactField,
  ListInput,
  LiveCheck,
  QField,
  S0,
  SourceControl,
  USER_SOURCES,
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
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const STEPS_AI = [
  { id: "identity", label: "Identity", intro: "What the IP is, how it is integrated, and what it does." },
  { id: "compute", label: "Compute", intro: "Precisions, clock, MACs per cycle, structure and buffers: what the cost model needs." },
  { id: "cost", label: "Area and power", intro: "Area, static power, energy per operation and offload overheads." },
  { id: "check", label: "Check", intro: "What the exploration engine's models will do with the card." },
  { id: "review", label: "Review", intro: "Check the summary, then save the card in the study data." },
];
const STEPS_FN = [
  STEPS_AI[0],
  { id: "functions", label: "Functions", intro: "What the IP does, in the engine's function vocabulary, with throughput, latency and energy." },
  STEPS_AI[2],
  STEPS_AI[3],
  STEPS_AI[4],
];

const PATTERN_WORDS = { in_core: "In the core pipeline", tightly_coupled: "Tightly coupled, in the compute cluster", decoupled: "Decoupled, with its own DMA" };
const PATTERN_SHORT = { in_core: "in core", tightly_coupled: "tightly coupled", decoupled: "decoupled" };
const NEEDS_PE_COUNT = new Set(["systolic_array", "fixed_function_dla", "matrix_extension"]);
const AI_SECTIONS = ["precisions", "compute", "buffers", "size_options"];
const FN_SECTIONS = ["functions", "safety"];
const word = (s) => String(s || "").replace(/_/g, " ");
const STRUCT_WORDS = { pe_count: "Processing elements", rows: "Rows", cols: "Columns", lanes: "Lanes", vlen: "Vector length", tiles: "Tiles", vector_units: "Vector units" };
const MODEL_WORDS = { ops_per_cycle: "Operations per cycle", mapping_efficiency: "Mapping efficiency", initiation_interval: "Initiation interval", reconfig_time: "Reconfiguration time", accumulator_bytes: "Accumulator width" };
/** The engine's help text without schema and register remarks. */
const helpText = (s) => {
  const t = engineText(String(s || "")).replace(/\s*\((?:schema|MODELS)[^)]*\)/g, "").replace(/;?\s*schema \d+(?:\.\d+)*/g, "").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : null;
};
const UNUSED = /not used by the current models/i;
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// ------------------------------------------------------------------------------------------------ the document
const emptyValue = (v) => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));
const isLeaf = (v) => isObj(v) && "source" in v && ("value" in v || "values" in v);

/** Drops blank values; an object that becomes empty is dropped unless the loaded card had it (so nothing is "added"). */
function prune(v, orig) {
  if (isLeaf(v)) {
    if ("values" in v) return Array.isArray(v.values) && v.values.length ? v : undefined;
    if (emptyValue(v.value)) return undefined;
    if (Array.isArray(v.value) && !v.value.length && !String(v.ref || "").trim()) return undefined;
    return v;
  }
  if (Array.isArray(v)) return v.map((x, i) => prune(x, Array.isArray(orig) ? orig[i] : undefined)).filter((x) => x !== undefined);
  if (isObj(v)) {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined || x === null || x === "") continue;
      const p = prune(x, isObj(orig) ? orig[k] : undefined);
      if (p !== undefined) out[k] = p;
    }
    if (Object.keys(out).length) return out;
    // an empty object is kept only when the loaded card had it empty too
    return isObj(orig) && !Object.keys(orig).length ? out : undefined;
  }
  return v;
}

const listLeaf = (f) => ({ value: (f && Array.isArray(f.value) && f.value) || [], source: (f && f.source) || "assumption", ref: (f && f.ref) || "" });

function toDocument(draft, vocab, schemaVersion) {
  const d = clone(draft.doc);
  const orig = draft.loaded || {};
  const ai = d.family === "ai_numeric";
  const modelled = ai && !!vocab.model_of_class[d.pe_class];
  const ticked = new Set((d.precisions && Array.isArray(d.precisions.value) && d.precisions.value) || []);
  const byPrecision = (m) => Object.fromEntries(Object.entries(m || {}).filter(([p]) => ticked.has(p)));

  const doc = { ...d, kind: "pe_card", schema_version: schemaVersion || d.schema_version, id: (d.id || "").trim(), name: (d.name || "").trim(), description: (d.description || "").trim() };
  if (doc.card_type !== "partner") delete doc.partner;
  doc.interfaces = listLeaf(d.interfaces);
  doc.integration = listLeaf(d.integration);
  const isa = d.isa_extensions && Array.isArray(d.isa_extensions.value) ? d.isa_extensions.value : [];
  if (doc.integration.value.includes("in_core") && isa.length) doc.isa_extensions = { ...listLeaf(d.isa_extensions), value: isa };
  else delete doc.isa_extensions;
  if (d.compute) d.compute.macs_per_cycle = byPrecision(d.compute.macs_per_cycle);
  if (d.energy) d.energy.per_mac = byPrecision(d.energy.per_mac);

  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (["interfaces", "integration", "kind", "schema_version", "id", "name", "description", "card_type", "family", "pe_class"].includes(k)) {
      out[k] = v;
      continue;
    }
    if (v === null || v === undefined || v === "") continue;
    if (k === "compute" || k === "energy") {
      const p = prune(k === "compute" ? d.compute : d.energy, orig[k]);
      if (p !== undefined) out[k] = p;
      continue;
    }
    if (k === "buffers") {
      const list = (d.buffers || []).filter((b) => modelled || (b.size && !emptyValue(b.size.value)));
      out.buffers = list.map((b, i) => prune(b, (orig.buffers || [])[i]) || { name: b.name, level: b.level });
      continue;
    }
    if (k === "functions") {
      out.functions = (d.functions || []).map((f, i) => prune(f, (orig.functions || [])[i]) || { function: f.function, category: f.category });
      continue;
    }
    const p = prune(v, orig[k]);
    if (p !== undefined) out[k] = p;
  }
  if (modelled && !out.compute) out.compute = {};
  if (ai && !out.buffers) out.buffers = [];
  if (!ai && !out.functions) out.functions = [];
  if (out.buffers && !out.buffers.length && !ai && !("buffers" in orig)) delete out.buffers;
  if (out.functions && !out.functions.length && ai && !("functions" in orig)) delete out.functions;
  if (out.compute && !Object.keys(out.compute).length && !modelled && !("compute" in orig)) delete out.compute;
  if (out.energy && !Object.keys(out.energy).length && !("energy" in orig)) delete out.energy;
  return out;
}

function freshCard(vocab) {
  const classes = vocab.classes.ai_numeric || [];
  return {
    kind: "pe_card",
    id: "",
    name: "",
    description: "",
    card_type: "partner",
    partner: null,
    family: "ai_numeric",
    pe_class: classes.includes("vector_unit") ? "vector_unit" : classes[0],
    interfaces: { ...S0(), value: [] },
    integration: { ...S0(), value: [] },
    precisions: null,
    compute: { structure: {}, macs_per_cycle: {} },
    buffers: [{ name: "local", level: "local" }],
    energy: { per_mac: {}, per_byte: {} },
    overheads: {},
    functions: [],
  };
}

const emptyFunction = (vocab) => ({ function: (vocab.functions[0] || {}).id || "", category: (vocab.functions[0] || {}).category || "" });

// ------------------------------------------------------------------------------------------------ page
export default function CardWizardPage({ params, query, route }) {
  const inStudy = !!(route && route.step);
  const editId = inStudy ? params.card || null : params && params.id ? params.id : null;
  const from = !editId && query.get("mode") === "copy" ? query.get("from") : null;
  const mode = editId ? "replace" : from ? "copy" : "create";
  const back = inStudy ? `/study/${encodeURIComponent(params.id)}/explore` : null;
  return html`<${Wizard} key=${`${mode}:${editId || from || ""}`} mode=${mode} editId=${editId} from=${from} back=${back} />`;
}

function Header({ mode, srcId, scope, name, back }) {
  if (back) {
    const title = mode === "replace" ? `Edit ${name || srcId}` : "Your IP";
    return html`<${PageHeader} title=${title} breadcrumb=${[{ label: "Exploration", href: `#${back}` }, { label: "Your IP" }]} />`;
  }
  const title = mode === "replace" ? `Edit ${name || srcId}` : mode === "copy" ? `Copy of ${name || srcId}` : "New IP card";
  const crumbs = [{ label: "IP cards", href: LIB.cards() }];
  if (mode === "replace") crumbs.push({ label: name || srcId, href: LIB.card(srcId) }, { label: "Edit" });
  else crumbs.push({ label: mode === "copy" ? "Copy" : "New IP card" });
  return html`<${PageHeader}
    title=${title}
    breadcrumb=${crumbs}
  />`;
}

function Wizard({ mode, editId, from, back }) {
  const scope = useScope();
  const { info } = useApp();
  const schemaVersion = info && info.airchitec ? info.airchitec.schema_version : null;
  const [vocab, vocabError, retryVocab] = useCardVocab();
  const write = useWrite();
  const ucs = useUseCases();
  const srcId = editId || from;
  const draftKey = `veloarch.draft.card.${mode}.${srcId || "new"}`;
  const [draft, setDraft, clearDraft, restored, replaceDraft] = useDraft(draftKey, null);
  const [source, setSource] = useState({ card: null, error: null, attempt: 0 });
  const [step, setStep] = useState("identity");
  const [open, setOpen] = useState({ "B:0": true }); // the first buffer open: its size is required
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [staleHidden, setStaleHidden] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    if (!srcId) return undefined;
    let alive = true;
    air.get(withScenario(`/api/cards/${enc(srcId)}`, scope.scenario)).then(
      (r) => alive && setSource((s) => ({ ...s, card: r.card, error: null })),
      (err) => alive && setSource((s) => ({ ...s, error: err })),
    );
    return () => {
      alive = false;
    };
  }, [srcId, source.attempt]);

  useEffect(() => {
    if (draft || !vocab) return;
    if (mode === "create") {
      // nothing was loaded: the empty sections of a fresh card are not kept when they stay empty
      replaceDraft({ doc: freshCard(vocab), loaded: {}, idEdited: false });
    } else if (source.card) {
      const doc = clone(source.card);
      if (mode === "copy") {
        doc.id = `${source.card.id}_copy`;
        doc.name = `${source.card.name || source.card.id} (copy)`;
        if (doc.card_type === "partner") {
          doc.card_type = "generic";
          delete doc.partner;
        }
      }
      replaceDraft({ doc, loaded: clone(doc), idEdited: true });
    }
  }, [draft, vocab, source.card]);

  const ready = !!(vocab && draft);
  const document = useMemo(() => (ready ? toDocument(draft, vocab, schemaVersion) : null), [ready && JSON.stringify(draft.doc), vocab, schemaVersion]);
  const docKey = document && (document.id || document.name) ? JSON.stringify([document, scope.scenario]) : null;
  const live = useLiveCheck(
    () => air.post(withScenario("/api/cards/check", scope.scenario), { document, mode, copied_from: from || null }),
    docKey,
    600,
  );
  const res = docKey ? live.res : null;

  if (vocabError) return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} />
    <${ErrorPanel} title="The wizard could not start" error=${vocabError} onRetry=${retryVocab} />`;
  if (source.error && !draft) {
    return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} />
      ${source.error.status === 404
        ? html`<${EmptyState}
            icon="package"
            title="This IP card is not in this data scope"
            description="It may have been removed, or it exists only in another study's data."
            action=${html`<${Button} href=${LIB.cards()} icon="arrow-left">All IP cards</${Button}>`}
          />`
        : html`<${ErrorPanel} title="The IP card could not be loaded" error=${source.error} onRetry=${() => setSource((s) => ({ ...s, attempt: s.attempt + 1 }))} />`}`;
  }
  if (!ready) return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} /><${Loading} label="Preparing the wizard…" />`;

  const doc = draft.doc;
  const ai = doc.family === "ai_numeric";
  const set = (patch) => setDraft((d) => ({ ...d, doc: { ...d.doc, ...(typeof patch === "function" ? patch(d.doc) : patch) } }));
  const setIn = (key, patch) => set((d) => ({ [key]: { ...(d[key] || {}), ...patch } }));
  const toggle = (key, on) => setOpen((o) => ({ ...o, [key]: on === undefined ? !o[key] : on }));
  const model = vocab.model_of_class[doc.pe_class];
  const check = res && res.check;
  const fatal = (check && check.fatal) || [];
  const canSave = !!(res && res.ok && check && !fatal.length && !live.busy);
  const idBad = idProblem((doc.id || "").trim(), "id");
  const list = ai ? STEPS_AI : STEPS_FN;
  const steps = list.map((s) => ({
    ...s,
    done:
      s.id === "identity"
        ? !!(doc.id && doc.name && !idBad && doc.integration && (doc.integration.value || []).length)
        : s.id === "compute"
          ? !!(doc.compute && doc.compute.frequency && doc.precisions && (doc.precisions.value || []).length)
          : s.id === "functions"
            ? (doc.functions || []).length > 0 || !!doc.safety
            : s.id === "cost"
              ? !!(
                  (doc.area && isNum(doc.area.value)) ||
                  Object.values(doc.energy || {}).some((v) => v && (isNum(v.value) || Object.values(v).some((x) => x && isNum(x.value)))) ||
                  Object.values(doc.overheads || {}).some((v) => v && isNum(v.value))
                )
              : s.id === "check"
                ? canSave
                : false,
  }));
  const stepIds = list.map((s) => s.id);
  const current = list.find((s) => s.id === step) || list[0];
  const index = stepIds.indexOf(current.id);
  const cardName = doc.name || doc.id || "the card";

  const setFamily = (fam) => {
    if (fam === doc.family) return;
    setDraft((dr) => {
      const loaded = dr.loaded || {};
      const next = { ...dr.doc, family: fam, pe_class: vocab.classes[fam][0] };
      // the sections the new family does not show go back to what was loaded: they are kept, never typed
      const restore = fam === "non_ai" ? AI_SECTIONS : FN_SECTIONS;
      for (const k of restore) {
        if (k in loaded) next[k] = clone(loaded[k]);
        else delete next[k];
      }
      if (fam === "non_ai") {
        next.energy = { ...(dr.doc.energy || {}), per_mac: clone((loaded.energy || {}).per_mac || {}), per_byte: clone((loaded.energy || {}).per_byte || {}) };
        if (!(next.functions || []).length) next.functions = [emptyFunction(vocab)];
      }
      return { ...dr, doc: next };
    });
  };

  const cancel = () => navigate(back || (mode === "replace" ? LIB.card(editId) : LIB.cards()));
  const discard = () => {
    clearDraft();
    replaceDraft(null);
    setStaleHidden(true);
    if (srcId) setSource((s) => ({ ...s, card: null, attempt: s.attempt + 1 }));
  };
  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const r = await write("/docs", { document, mode, copied_from: from || null }, { reason: WHY.card });
      if (r === null) return;
      clearDraft();
      toast.success(mode === "replace" ? `“${cardName}” saved.` : back ? `“${cardName}” added.` : `“${cardName}” added to the study data.`);
      navigate(back || LIB.card(r.document.id));
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${cancel}>Cancel</${Button}>
    <${Button} variant="secondary" icon="arrow-left" disabled=${index <= 0} onClick=${() => setStep(stepIds[index - 1])}>Back</${Button}>
    ${index < stepIds.length - 1
      ? html`<${Button} variant="primary" iconRight="arrow-right" onClick=${() => setStep(stepIds[index + 1])}>Next</${Button}>`
      : html`<${Button} variant="primary" icon="check" loading=${saving} disabled=${!canSave} onClick=${save}>${scope.isBase ? "Save in a study…" : "Save"}</${Button}>`}
  `;

  const panel = html`<${LiveCheck} res=${res} busy=${live.busy} idle="Give the card a name to start the check.">
    ${res && res.ok && check
      ? fatal.length
        ? html`<${Callout} kind="error" title="The models cannot use it yet" />`
        : html`<p class="dd-note">${check.excluded ? "Kept as a record: no model evaluates it." : "The models can use this card."}</p>`
      : null}
  </${LiveCheck}>`;

  const props = { doc, set, setIn, vocab, open, toggle, model, sources: USER_SOURCES };
  return html`<${Header} mode=${mode} srcId=${srcId} scope=${scope} name=${source.card ? source.card.name : null} back=${back} />
    ${saveError
      ? html`<${Callout} kind="error" class="mb-16" title="The card was not saved">${errorText(saveError)}</${Callout}>`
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
      step=${current.id}
      onStep=${setStep}
      title=${current.label}
      intro=${current.intro}
      panel=${panel}
      footer=${footer}
      status=${html`<${FootStatus} res=${res} busy=${live.busy} onShow=${scrollToLive} />`}
    >
      ${current.id === "identity" ? html`<${IdentityStep} ...${props} mode=${mode} own=${!!back} setDraft=${setDraft} setFamily=${setFamily} />` : null}
      ${current.id === "compute" ? html`<${ComputeStep} ...${props} />` : null}
      ${current.id === "functions" ? html`<${FunctionsStep} ...${props} />` : null}
      ${current.id === "cost" ? html`<${CostStep} ...${props} />` : null}
      ${current.id === "check" ? html`<${CheckStep} res=${res} busy=${live.busy} ucs=${ucs} onSheet=${() => setSheetOpen(true)} />` : null}
      ${current.id === "review"
        ? html`<${ReviewStep} draft=${draft} document=${document} res=${res} busy=${live.busy} canSave=${canSave} mode=${mode} from=${from} scope=${scope} vocab=${vocab} />`
        : null}
    </${WizardLayout}>
    <${Dialog}
      open=${sheetOpen && !!(check && check.request_sheet)}
      size="lg"
      title="Request sheet"
      description=${cardName}
      onClose=${() => setSheetOpen(false)}
      footer=${html`
        <${Button} variant="secondary" icon="download" onClick=${() => downloadBlob(check.request_sheet, `request_sheet_${doc.id || "card"}.md`, "text/markdown")}>Download (.md)</${Button}>
        <${Button} variant="primary" onClick=${() => setSheetOpen(false)}>Close</${Button}>
      `}
    >
      ${check && check.request_sheet ? html`<${Markdown} text=${check.request_sheet} />` : null}
    </${Dialog}>`;
}

// ------------------------------------------------------------------------------------------------ step 1
function IdentityStep({ doc, set, setDraft, setFamily, vocab, mode, own, sources, model }) {
  const partnerWords = useSession().partner_ips_in_explorations !== false;
  const idErr = doc.id ? idProblem(doc.id.trim(), "id") : null;
  const slug = (s) => (s || "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const patterns = (doc.integration && doc.integration.value) || [];
  const classes = vocab.classes[doc.family] || [];
  return html`
    <${WzSection}>
      <div class="wz-grid-2">
        <${Field} label="Name" required>
          <${Input}
            value=${doc.name || ""}
            placeholder="e.g. Edge NPU 256"
            onChange=${(v) =>
              setDraft((d) => ({ ...d, doc: { ...d.doc, name: v, id: mode === "create" && !d.idEdited ? (slug(v) ? `USR_${slug(v)}` : "") : d.doc.id } }))}
          />
        </${Field}>
        ${doc.card_type === "partner"
          ? html`<${FactField} label=${partnerWords ? "Partner" : "Your organisation"} required f=${doc.partner || null} placeholder="e.g. ACME" sources=${sources} onChange=${(f) => set({ partner: f })} />`
          : null}
      </div>
      ${own && doc.card_type === "partner"
        ? null
        : html`<div class="wz-grid-2">
            <${Field} label="Type">
              <${Segmented}
                value=${doc.card_type}
                onChange=${(t) => set({ card_type: t, partner: t === "partner" ? doc.partner || null : undefined })}
                options=${[{ value: "partner", label: partnerWords ? "Partner IP" : "Your IP" }, { value: "generic", label: "Generic template" }]}
                ariaLabel="Type"
              />
            </${Field}>
          </div>`}
    </${WzSection}>
    <${WzSection} title="What does it do?">
      <div class="wz-tiles" role="group" aria-label="Family">
        <button type="button" class="wz-tile" aria-pressed=${doc.family === "ai_numeric" ? "true" : "false"} onClick=${() => setFamily("ai_numeric")}>
          <span class="wz-tile-title" data-tip="Multiply-accumulates of network layers and numeric kernels, priced by a cost model per class"><${Icon} name="cpu" size=${16} />Runs AI or numeric layers</span>
        </button>
        <button type="button" class="wz-tile" aria-pressed=${doc.family === "non_ai" ? "true" : "false"} onClick=${() => setFamily("non_ai")}>
          <span class="wz-tile-title" data-tip="Crypto, network, safety, monitoring or virtualisation, matched with what the use cases ask for"><${Icon} name="shield-check" size=${16} />Provides a function</span>
        </button>
      </div>
      <div class="wz-grid-2">
        <${Field} label=${tipLabel("Class", doc.family === "ai_numeric" ? (model ? `Priced by the ${classLabel(model).toLowerCase()} cost model.` : "No cost model evaluates this class; the card is kept as a record.") : null)} required>
          <${Select}
            value=${doc.pe_class}
            options=${classes.map((c) => ({ value: c, label: vocab.model_of_class[c] ? `${classLabel(c)} · ${classLabel(vocab.model_of_class[c]).toLowerCase()} model` : classLabel(c) }))}
            onChange=${(v) => set({ pe_class: v })}
          />
        </${Field}>
      </div>
    </${WzSection}>
    <${WzSection} title="Integration" description="How the IP can be attached: inside the core pipeline, next to the core in the compute cluster, or in its own domain.">
      <${ListFactField}
        label="Integration patterns"
        required
        f=${doc.integration}
        options=${vocab.patterns}
        labels=${PATTERN_WORDS}
        sources=${sources}
        onChange=${(f) => set({ integration: f })}
      />
      ${patterns.includes("in_core")
        ? html`<div class="wz-grid-2">
            <${Field} label=${tipLabel("ISA extensions it adds to the core", "Comma-separated, e.g. Zve32x, Zve32f. The core's ISA filters count them.")}>
              <${ListInput} value=${doc.isa_extensions && doc.isa_extensions.value} placeholder="Zve32x, Zve32f" onChange=${(v) => set({ isa_extensions: v ? { ...(doc.isa_extensions || S0()), value: v } : undefined })} />
            </${Field}>
            ${doc.isa_extensions && (doc.isa_extensions.value || []).length
              ? html`<${Field} label="Source of the ISA extensions"><${SourceControl} value=${doc.isa_extensions} sources=${sources} label="ISA extensions" onChange=${(s) => set({ isa_extensions: { ...doc.isa_extensions, ...s } })} /></${Field}>`
              : null}
          </div>`
        : null}
      <${Advanced} open=${!!idErr}>
        <div class="wz-grid-2">
          <${Field} label=${tipLabel("Id", mode === "replace" ? "The id of a saved card cannot change." : "Letters, digits, “_”, “.” and “-”.")} required error=${idErr}>
            <${Input}
              value=${doc.id || ""}
              mono
              disabled=${mode === "replace"}
              placeholder="USR_EDGE_NPU_256"
              autocomplete="off"
              spellcheck="false"
              onChange=${(v) => setDraft((d) => ({ ...d, idEdited: true, doc: { ...d.doc, id: v } }))}
            />
          </${Field}>
        </div>
        <${Field} label="Description">
          <${Textarea} value=${doc.description || ""} rows=${2} placeholder="What the IP is and where its numbers come from" onChange=${(v) => set({ description: v })} />
        </${Field}>
        <${ListFactField}
          label="Interfaces"
          f=${doc.interfaces}
          options=${vocab.interfaces}
          sources=${sources}
          hint="With cv_x_if, the function model treats a function card as an ISA extension of the core. The other interfaces are recorded, not modelled."
          onChange=${(f) => set({ interfaces: f })}
        />
      </${Advanced}>
    </${WzSection}>`;
}

// ------------------------------------------------------------------------------------------------ step 2 (AI)
function ComputeStep({ doc, set, setIn, vocab, sources, model, open, toggle }) {
  const compute = doc.compute || {};
  const precs = (doc.precisions && doc.precisions.value) || [];
  const setCompute = (patch) => setIn("compute", patch);
  const req = !!model;
  const buffers = doc.buffers || [];
  const setBuffer = (i, patch) => set((d) => ({ buffers: (d.buffers || []).map((b, k) => (k === i ? { ...b, ...patch } : b)) }));
  const addBuffer = () => {
    set((d) => ({ buffers: [...(d.buffers || []), { name: (d.buffers || []).length ? `buf${(d.buffers || []).length}` : "local", level: "local" }] }));
    toggle(`B:${buffers.length}`, true);
  };
  const sizes = doc.size_options && doc.size_options.pe_count;
  // processing elements first (enough for every model); rows, lanes, vector length… under "More structure"
  const structFields = vocab.fields.structure || [];
  const structField = (f) => html`<${QField}
    key=${f.name}
    label=${STRUCT_WORDS[f.name] || cap(word(f.name))}
    hint=${f.help && f.name !== "pe_count" ? helpText(f.help) : null}
    required=${req && f.name === "pe_count" && (NEEDS_PE_COUNT.has(doc.pe_class) || !Object.values(compute.structure || {}).some((q) => q && isNum(q.value)))}
    q=${(compute.structure || {})[f.name] || null}
    units=${f.units || ["1"]}
    integer
    min=${1}
    sources=${sources}
    onChange=${(q) => setCompute({ structure: { ...(compute.structure || {}), [f.name]: q } })}
  />`;
  const more = (vocab.fields.compute || []).filter((f) => f.name !== "frequency" && !UNUSED.test(f.help || ""));
  return html`
    <${WzSection}
      title="Precisions and clock"
      description=${model
        ? `The ${classLabel(model).toLowerCase()} cost model prices this card. Fields it needs are marked; what you leave out it takes from the engine's defaults, listed in the Check step.`
        : "No cost model evaluates this class, so nothing here is required; what you enter is kept as the card's facts."}
    >
      <${ListFactField} label="Precisions it computes" required=${req} f=${doc.precisions || null} options=${vocab.precisions} sources=${sources} onChange=${(f) => set({ precisions: f })} />
      <div class="wz-grid-3">
        <${QField} label="Clock frequency" required=${req} q=${compute.frequency || null} units=${["MHz"]} min=${0} sources=${sources} onChange=${(q) => setCompute({ frequency: q })} />
        ${precs.map(
          (p) => html`<${QField}
            key=${p}
            label=${`MACs per cycle at ${p}`}
            required=${req}
            q=${(compute.macs_per_cycle || {})[p] || null}
            units=${["MAC/cycle"]}
            min=${0}
            sources=${sources}
            onChange=${(q) => setCompute({ macs_per_cycle: { ...(compute.macs_per_cycle || {}), [p]: q } })}
          />`,
        )}
      </div>
      ${!precs.length ? html`<p class="dd-note">Tick the precisions first.</p>` : null}
    </${WzSection}>
    <${WzSection} title="Structure" description="A systolic array needs rows and columns, or a number of processing elements.">
      <div class="wz-grid-3">${structFields.filter((f) => f.name === "pe_count").map(structField)}</div>
      <${Advanced} summary="More structure" open=${structFields.some((f) => f.name !== "pe_count" && (compute.structure || {})[f.name])}>
        <div class="wz-grid-3">${structFields.filter((f) => f.name !== "pe_count").map(structField)}</div>
      </${Advanced}>
      <${Advanced} summary="Size options">
      <div class="wz-grid-2">
        <${Field} label=${tipLabel("Sizes it can be built with", "Numbers of processing elements, comma-separated, e.g. 128, 256, 512. The exploration can vary them.")}>
          <${ListInput}
            value=${sizes && sizes.values}
            numeric
            placeholder="128, 256, 512"
            onChange=${(v) =>
              set((d) => ({
                size_options: { ...(d.size_options || {}), pe_count: v ? { ...((d.size_options || {}).pe_count || S0()), values: v, unit: "1" } : undefined },
              }))}
          />
        </${Field}>
        ${sizes && (sizes.values || []).length
          ? html`<${Field} label="Source of the sizes">
              <${SourceControl} value=${sizes} sources=${sources} label="Sizes" onChange=${(s) => set((d) => ({ size_options: { ...d.size_options, pe_count: { ...d.size_options.pe_count, ...s } } }))} />
            </${Field}>`
          : null}
      </div>
      </${Advanced}>
    </${WzSection}>
    <${WzSection}
      title="Buffers"
      description="One local or scratchpad buffer with a size is needed: without on-chip storage every layer's traffic is unbounded."
      actions=${html`<${Button} size="sm" icon="plus" onClick=${addBuffer}>Add buffer</${Button}>`}
    >
      ${buffers.length
        ? html`<div class="wz-items">
            ${buffers.map((b, i) => {
              const key = `B:${i}`;
              const summary = [b.level, b.size && isNum(b.size.value) ? `${fmtExact(b.size.value)} KiB` : null, b.bandwidth && isNum(b.bandwidth.value) ? `${fmtNum(b.bandwidth.value)} GB/s` : null]
                .filter(Boolean)
                .join(" · ");
              return html`<${WzItem}
                key=${key}
                index=${i + 1}
                title=${b.name || "Unnamed buffer"}
                summary=${summary}
                open=${!!open[key]}
                onToggle=${() => toggle(key)}
                actions=${html`<${IconButton} icon="trash-2" size="sm" label=${`Remove buffer ${b.name || i + 1}`} onClick=${() => set((d) => ({ buffers: d.buffers.filter((_, k) => k !== i) }))} />`}
              >
                <div class="wz-grid-3">
                  <${Field} label="Name" required><${Input} value=${b.name || ""} onChange=${(v) => setBuffer(i, { name: v })} /></${Field}>
                  <${Field} label="Level">
                    <${Select} value=${b.level} options=${vocab.memory_levels.map((m) => ({ value: m, label: cap(m) }))} onChange=${(v) => setBuffer(i, { level: v })} />
                  </${Field}>
                  <${QField} label="Size" required q=${b.size || null} units=${["KiB"]} min=${0} sources=${sources} onChange=${(q) => setBuffer(i, { size: q })} />
                  <${QField}
                    label="Bandwidth"
                    required=${doc.pe_class === "near_memory" && b.level !== "system"}
                    q=${b.bandwidth || null}
                    units=${["GB/s"]}
                    min=${0}
                    sources=${sources}
                    onChange=${(q) => setBuffer(i, { bandwidth: q })}
                  />
                  <${QField} label="Banks" q=${b.banks || null} units=${["1"]} integer min=${1} sources=${sources} onChange=${(q) => setBuffer(i, { banks: q })} />
                  <${QField} label="Ports" q=${b.ports || null} units=${["1"]} integer min=${1} sources=${sources} onChange=${(q) => setBuffer(i, { ports: q })} />
                </div>
              </${WzItem}>`;
            })}
          </div>`
        : html`<${EmptyState} compact icon="database" title="No buffers" action=${html`<${Button} icon="plus" onClick=${addBuffer}>Add buffer</${Button}>`} />`}
    </${WzSection}>
    <${Advanced} summary="More of the model (optional)">
      <div class="wz-grid-3">
        ${more.map(
          (f) => html`<${QField}
            key=${f.name}
            label=${MODEL_WORDS[f.name] || cap(word(f.name))}
            hint=${f.help ? helpText(f.help) : null}
            q=${compute[f.name] || null}
            units=${f.units || ["1"]}
            min=${0}
            sources=${sources}
            onChange=${(q) => setCompute({ [f.name]: q })}
          />`,
        )}
      </div>
      <${ListFactField} label="Dataflows" f=${compute.dataflows || null} options=${vocab.dataflows} labels=${Object.fromEntries(vocab.dataflows.map((x) => [x, word(x)]))} sources=${sources} onChange=${(f) => setCompute({ dataflows: f })} />
    </${Advanced}>`;
}

// ------------------------------------------------------------------------------------------------ step 2 (functions)
function FunctionsStep({ doc, set, vocab, sources, open, toggle }) {
  const fns = doc.functions || [];
  const spec = Object.fromEntries((vocab.fields.function || []).map((f) => [f.name, f]));
  const fnOf = (id) => vocab.functions.find((f) => f.id === id);
  const setFn = (i, patch) => set((d) => ({ functions: (d.functions || []).map((f, k) => (k === i ? { ...f, ...patch } : f)) }));
  const add = () => {
    set((d) => ({ functions: [...(d.functions || []), emptyFunction(vocab)] }));
    toggle(`F:${fns.length}`, true);
  };
  const safety = doc.safety || null;
  const setSafety = (patch) => set((d) => ({ safety: { ...(d.safety || {}), ...patch } }));
  return html`
    <${WzSection}
      title=${fns.length ? plural(fns.length, "function") : "No functions yet"}
      description="The function model matches these entries with what the use cases ask for. A throughput or a latency makes a rate demand evaluable; properties satisfy required needs."
      actions=${html`<${Button} size="sm" icon="plus" onClick=${add}>Add function</${Button}>`}
    >
      ${fns.length
        ? html`<div class="wz-items">
            ${fns.map((f, i) => {
              const [fnId, ...rest] = String(f.function || "").split(":");
              const suffix = rest.join(":");
              const known = fnOf(fnId);
              const key = `F:${i}`;
              const tp = f.throughput && isNum(f.throughput.value) ? `${fmtNum(f.throughput.value)} ${f.throughput.unit}` : null;
              return html`<${WzItem}
                key=${key}
                index=${i + 1}
                title=${word(fnId) || "Function"}
                summary=${[suffix, known ? known.category : f.category, tp].filter(Boolean).join(" · ")}
                open=${!!open[key]}
                onToggle=${() => toggle(key)}
                actions=${html`<${IconButton} icon="trash-2" size="sm" label=${`Remove function ${i + 1}`} onClick=${() => set((d) => ({ functions: d.functions.filter((_, k) => k !== i) }))} />`}
              >
                <div class="wz-grid-2">
                  <${Field} label="Function" required>
                    <${Select}
                      value=${fnId}
                      options=${vocab.functions.map((x) => ({ value: x.id, label: `${word(x.id)}: ${x.description}` }))}
                      onChange=${(v) => setFn(i, { function: suffix ? `${v}:${suffix}` : v, category: (fnOf(v) || {}).category || f.category })}
                    />
                  </${Field}>
                  <${Field} label=${tipLabel("Algorithm or operation", "Optional: narrows the function, e.g. SHA-3 or ML-KEM-768/encaps.")}>
                    <${Input} value=${suffix} placeholder="Optional" onChange=${(v) => setFn(i, { function: v.trim() ? `${fnId}:${v.trim()}` : fnId })} />
                  </${Field}>
                </div>
                <div class="wz-grid-3">
                  <${QField}
                    label="Throughput"
                    hint="ops/s for crypto, frames/s for network, MB/s for trace, events/s for monitors."
                    q=${f.throughput || null}
                    units=${(spec.throughput && spec.throughput.units) || ["ops/s"]}
                    min=${0}
                    sources=${sources}
                    onChange=${(q) => setFn(i, { throughput: q })}
                  />
                  <${QField} label="Latency" q=${f.latency || null} units=${(spec.latency && spec.latency.units) || ["us"]} min=${0} sources=${sources} onChange=${(q) => setFn(i, { latency: q })} />
                  <${QField} label="Energy per operation" q=${f.energy_per_op || null} units=${(spec.energy_per_op && spec.energy_per_op.units) || ["nJ"]} min=${0} sources=${sources} onChange=${(q) => setFn(i, { energy_per_op: q })} />
                </div>
                <${Advanced}>
                  <div class="wz-grid-3">
                    <${QField} label="Cycles per operation" hint="In-core software or ISA extensions." q=${f.cycles_per_op || null} units=${(spec.cycles_per_op && spec.cycles_per_op.units) || ["cycle"]} min=${0} sources=${sources} onChange=${(q) => setFn(i, { cycles_per_op: q })} />
                    <${QField} label="Cycles per byte" hint="In-core, per byte of message." q=${f.cycles_per_byte || null} units=${(spec.cycles_per_byte && spec.cycles_per_byte.units) || ["cycle/B"]} min=${0} sources=${sources} onChange=${(q) => setFn(i, { cycles_per_byte: q })} />
                  </div>
                  <${ListFactField}
                    label="Properties it provides"
                    hint="Required needs ask for these, e.g. a random number generator needs true entropy."
                    f=${f.properties || null}
                    options=${vocab.properties}
                    labels=${Object.fromEntries(vocab.properties.map((x) => [x, word(x)]))}
                    sources=${sources}
                    onChange=${(p) => setFn(i, { properties: p })}
                  />
                </${Advanced}>
              </${WzItem}>`;
            })}
          </div>`
        : html`<${EmptyState} compact icon="shield-check" title="No functions" action=${html`<${Button} icon="plus" onClick=${add}>Add function</${Button}>`} />`}
    </${WzSection}>
    <${WzSection} title="Safety" description="For lockstep, ECC or a safety island.">
      <${Toggle}
        checked=${!!safety}
        label="This card provides a redundancy scheme"
        onChange=${(on) => set({ safety: on ? { schemes: { ...S0(), value: [] } } : undefined })}
      />
      ${safety
        ? html`
            <${ListFactField}
              label="Schemes"
              required
              f=${safety.schemes || null}
              options=${vocab.redundancy_schemes}
              labels=${Object.fromEntries(vocab.redundancy_schemes.map((x) => [x, word(x)]))}
              sources=${sources}
              onChange=${(f) => setSafety({ schemes: f })}
            />
            <div class="wz-grid-3">
              <${FactField} label="ASIL capability" f=${safety.asil_capability || null} options=${vocab.asil} sources=${sources} onChange=${(f) => setSafety({ asil_capability: f })} />
              <${QField} label="Redundancy factor" hint="Area and power of what it protects, as a multiple." q=${safety.redundancy_factor || null} units=${["1"]} min=${0} sources=${sources} onChange=${(q) => setSafety({ redundancy_factor: q })} />
              <${QField} label="Time factor" hint="For software schemes." q=${safety.time_factor || null} units=${["1"]} min=${0} sources=${sources} onChange=${(q) => setSafety({ time_factor: q })} />
            </div>
          `
        : null}
    </${WzSection}>`;
}

// ------------------------------------------------------------------------------------------------ step 3
function CostStep({ doc, set, setIn, vocab, sources }) {
  const energy = doc.energy || {};
  const precs = (doc.precisions && doc.precisions.value) || [];
  const patterns = ((doc.integration && doc.integration.value) || []).filter((p) => p !== "in_core");
  const ai = doc.family === "ai_numeric";
  const setEnergy = (patch) => setIn("energy", patch);
  return html`
    <${WzSection} title="Area and static power" description="Given here, or estimated by the engine's area model; the Check step says which.">
      <div class="wz-grid-3">
        <${QField} label="Area" q=${doc.area || null} units=${["mm2"]} min=${0} sources=${sources} onChange=${(q) => set({ area: q })} />
        <${QField} label="Static power" q=${energy.static_power || null} units=${["mW"]} min=${0} sources=${sources} onChange=${(q) => setEnergy({ static_power: q })} />
      </div>
    </${WzSection}>
    ${ai
      ? html`<${WzSection} title="Dynamic energy" description="Energy per multiply-accumulate at each precision, and per byte moved at each memory level.">
          ${precs.length
            ? html`<div class="wz-grid-3">
                ${precs.map(
                  (p) => html`<${QField}
                    key=${p}
                    label=${`Energy per MAC at ${p}`}
                    q=${(energy.per_mac || {})[p] || null}
                    units=${["pJ/MAC"]}
                    min=${0}
                    sources=${sources}
                    onChange=${(q) => setEnergy({ per_mac: { ...(energy.per_mac || {}), [p]: q } })}
                  />`,
                )}
              </div>`
            : html`<p class="dd-note">Tick the precisions in Compute first.</p>`}
          <div class="wz-grid-3">
            ${vocab.memory_levels.map(
              (m) => html`<${QField}
                key=${m}
                label=${`Energy per byte, ${m}`}
                q=${(energy.per_byte || {})[m] || null}
                units=${["pJ/B"]}
                min=${0}
                sources=${sources}
                onChange=${(q) => setEnergy({ per_byte: { ...(energy.per_byte || {}), [m]: q } })}
              />`,
            )}
          </div>
        </${WzSection}>`
      : null}
    <${WzSection} title="Offload overhead" description="Control or offload time per invocation, for each way the IP is attached outside the core.">
      ${patterns.length
        ? html`<div class="wz-grid-3">
            ${patterns.map(
              (p) => html`<${QField}
                key=${p}
                label=${`When ${PATTERN_SHORT[p] || word(p)}`}
                q=${(doc.overheads || {})[p] || null}
                units=${["us"]}
                min=${0}
                sources=${sources}
                onChange=${(q) => set((d) => ({ overheads: { ...(d.overheads || {}), [p]: q } }))}
              />`,
            )}
          </div>`
        : html`<p class="dd-note">${((doc.integration && doc.integration.value) || []).includes("in_core") ? "None in the core pipeline." : "Choose the integration in Identity first."}</p>`}
    </${WzSection}>`;
}

// ------------------------------------------------------------------------------------------------ step 4
const pctOrDash = (v) => (isNum(v) ? fmtPct(v) : DASH);

const filterText = (t) => engineText(String(t || "").replace(/\bF-[A-Za-z0-9-]+\s*\([^)]*\):\s*/g, ""));
const defaultText = (t) => (/^config\/[\w.-]+\.yaml\s+\S+$/.test(String(t || "")) ? "The engine's configuration" : engineText(t));

function CheckStep({ res, busy, onSheet, ucs }) {
  if (!res) {
    return busy ? html`<${Loading} label="Checking the card…" />` : html`<${EmptyState} compact icon="circle-dashed" title="Nothing to check yet" />`;
  }
  if (!res.ok) {
    return html`<${Callout} kind="error" title="Not valid yet: see the live check" />`;
  }
  const c = res.check;
  if (!c) return html`<${Loading} label="Running the models…" />`;
  const fatal = c.fatal || [];
  const area = c.area_mm2;
  const power = c.static_mw;
  return html`<div class="stack gap-16">
    ${fatal.length
      ? html`<${Callout} kind="error" title="The models cannot use this card: fix to save">
          <ul class="wz-msgs">${fatal.map((f, i) => html`<li key=${i}><${Icon} name="circle-alert" size=${13} /><span>${cap(engineText(f))}</span></li>`)}</ul>
        </${Callout}>`
      : c.excluded
        ? html`<${Callout} kind="warning" title="No model evaluates this card: kept as a record" />`
        : html`<${Callout} kind="success" title="The models can use this card" />`}
    <${KeyValue}
      items=${[
        c.model ? ["Cost model", classLabel(c.model)] : null,
        area ? ["Area", isNum(area.value) ? html`${fmtNum(area.value)} mm² <span class="muted">· ${engineText(area.from)}</span>` : html`<span class="muted">${engineText(area.from)}</span>`] : null,
        power ? ["Static power", isNum(power.value) ? html`${fmtNum(power.value)} mW <span class="muted">· ${engineText(power.from)}</span>` : html`<span class="muted">${engineText(power.from)}</span>`] : null,
        isNum(c.design_points) ? ["Design points per use case", html`<span data-tip=${engineText(c.design_points_note) || undefined}>${fmtNum(c.design_points)}</span>`] : null,
        c.excluded ? ["Why no model", cap(engineText(c.excluded))] : null,
      ]}
    />
    <div>
    ${c.probe
      ? html`<${Details} summary=${tipLabel("A reading of the cost model", `The layers of a reference workload (${c.probe.workload}, ${engineText(String(c.probe.layers))} layers) fed at ${fmtNum(c.probe.feed_bandwidth_gbs)} GB/s. A reading under the model's assumptions, not a benchmark.`)}>
          <${Table}
            dense
            rowKey="precision"
            rows=${c.probe.per_precision || []}
            columns=${[
              { key: "precision", label: "Precision" },
              { key: "time_ms", label: "Time per inference", align: "right", render: (p) => (isNum(p.time_ms) ? `${fmtNum(p.time_ms)} ms` : "Cannot run") },
              { key: "energy_mj", label: "Energy", align: "right", render: (p) => (p.energy_counted ? `${fmtNum(p.energy_mj)} mJ` : html`<span class="muted">Not counted</span>`) },
              { key: "unsupported", label: "Layers it cannot run", render: (p) => ((p.unsupported || []).length ? engineText(p.unsupported.join("; ")) : html`<span class="muted">None</span>`) },
            ]}
            ariaLabel="Cost model reading"
          />
        </${Details}>`
      : null}
    ${(c.defaults || []).length
      ? html`<${Details} summary="Defaults the models use" meta=${String(c.defaults.length)}>
          <${Table}
            dense
            rowKey="path"
            rows=${c.defaults}
            columns=${[
              { key: "path", label: "Field", render: (x) => html`<span class="mono small">${x.path.replace(/^cost model: /, "")}</span>` },
              { key: "default", label: "Default used", render: (x) => defaultText(x.default) },
            ]}
            ariaLabel="Defaults used"
          />
        </${Details}>`
      : null}
    ${c.filters
      ? html`<${Details} summary="Use-case hard filters" meta=${`${c.filters.filter((f) => f.passes).length} of ${c.filters.length} pass`}>
          <${Table}
            dense
            rowKey="uc"
            rows=${c.filters}
            columns=${[
              { key: "uc", label: "Use case", render: (f) => html`<a href=${LIB.usecase(f.uc)}>${ucs.name(f.uc)}</a>` },
              {
                key: "passes",
                label: "Result",
                render: (f) =>
                  f.passes
                    ? html`<span class="status"><${Icon} name="circle-check" size=${14} />Passes</span>`
                    : html`<div><span class="status status-warning"><${Icon} name="circle-x" size=${14} />Fails</span>
                        ${Object.entries(f.failed || {}).map(([p, why]) => html`<div class="dd-note" key=${p}>${cap(PATTERN_SHORT[p] || word(p))}: ${filterText((why || []).join("; "))}</div>`)}
                      </div>`,
              },
            ]}
            ariaLabel="Use-case filters"
          />
        </${Details}>`
      : null}
    ${c.demands
      ? html`<${Details} summary=${tipLabel("Use-case demands it serves", c.demands_note ? cap(engineText(c.demands_note).replace(/\s*\(M\d+(?:\.\d+)*\)/g, "")) : null)} meta=${String(c.demands.length)}>
          ${c.demands.length
            ? html`<${Table}
                dense
                rowKey=${(x, i) => `${x.uc}-${x.demand}-${i}`}
                rows=${c.demands}
                columns=${[
                  { key: "uc", label: "Use case", render: (x) => ucs.name(x.uc) },
                  {
                    key: "demand",
                    label: "Demand",
                    render: (x) => html`<span data-tip=${[word(x.kind), x.host ? `host ${x.host}${isNum(x.host_mhz) ? ` (${fmtNum(x.host_mhz)} MHz)` : ""}` : null].filter(Boolean).join(" · ") || undefined}>${engineText(x.demand)}</span>`,
                  },
                  { key: "feasible", label: "Feasible", render: (x) => (x.feasible ? html`<span class="status"><${Icon} name="circle-check" size=${14} />Yes</span>` : html`<span class="status status-warning"><${Icon} name="circle-x" size=${14} />No</span>`) },
                  { key: "utilisation", label: "Load", align: "right", render: (x) => pctOrDash(x.utilisation) },
                  {
                    key: "latency",
                    label: "Latency",
                    align: "right",
                    render: (x) => (x.at_boot && isNum(x.boot_time_s) ? `${fmtNum(x.boot_time_s)} s of ${fmtNum(x.boot_deadline_s)} s at boot` : isNum(x.latency_us) ? `${fmtNum(x.latency_us)} µs` : null),
                  },
                  { key: "reasons", label: "Why not", render: (x) => ((x.reasons || []).length ? html`<span class="muted">${engineText(x.reasons.join("; "))}</span>` : null) },
                ]}
                ariaLabel="Use-case demands"
              />`
            : html`<p class="dd-note">No use case asks for these functions.</p>`}
        </${Details}>`
      : null}
    </div>
    ${c.request_sheet
      ? html`<div><${Button} size="sm" variant="ghost" icon="file-text" onClick=${onSheet} title="What to ask the IP owner to confirm or provide">Request sheet</${Button}></div>`
      : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 5
function ReviewStep({ draft, document, res, busy, canSave, mode, from, scope, vocab }) {
  const doc = draft.doc;
  const ai = doc.family === "ai_numeric";
  // what the saved document keeps of the family whose steps are not shown (computed from the document itself)
  const kept = [];
  if (document) {
    if (ai) {
      if ((document.functions || []).length) kept.push(plural(document.functions.length, "function entry", "function entries"));
      if (document.safety) kept.push("a safety block");
    } else {
      if (document.precisions && (document.precisions.value || []).length) kept.push("precisions");
      if (document.compute && Object.keys(document.compute).length) kept.push("compute values");
      if ((document.buffers || []).length) kept.push(plural(document.buffers.length, "buffer"));
    }
  }
  const where = scope.isBase ? "A study you choose" : scope.studyName || scope.label;
  const excluded = res && res.check && res.check.excluded;
  return html`<div class="stack gap-16 wz-review">
    ${busy
      ? html`<${Callout} kind="info" title="Checking the card…" />`
      : canSave
        ? html`<${Callout} kind="success" title=${excluded ? "Ready to save, as a record" : "Ready to save"} />`
        : html`<${Callout} kind="error" title="Not ready: see the live check and Check step" />`}
    <${KeyValue}
      items=${[
        ["Name", doc.name || null],
        ["Id", doc.id ? html`<span class="mono">${doc.id}</span>` : null],
        ["Kind", `${classLabel(doc.pe_class)} · ${FAMILY_LABEL[doc.family] || doc.family}`],
        ["Type", cardTypeLabel(doc.card_type)],
        ["Integration", ((doc.integration && doc.integration.value) || []).map((p) => PATTERN_SHORT[p] || p).join(", ") || "Not given"],
        kept.length ? ["Also kept", html`<span data-tip="Of the loaded card, not shown by these steps, saved as they were">${kept.join(", ")}</span>`] : null,
        ["Saved in", mode === "copy" ? `${where} (copy of ${from})` : where],
      ]}
    />
    <div class="row gap-8">
      <${Button} size="sm" variant="ghost" icon="download" onClick=${() => downloadBlob((res && res.document) || document, `${doc.id || "card"}.json`)}>Download JSON</${Button}>
    </div>
  </div>`;
}

