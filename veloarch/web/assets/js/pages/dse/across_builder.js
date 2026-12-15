/**
 * Library › Across use cases › Builder: assemble an architecture (start from a use case's best design, an example,
 * a saved architecture or an empty core), edit it, and see live how it fits every use case; search the smallest
 * changes; look at its block diagram on one use case; save it in the study data or download it as JSON.
 * Data: GET /api/fit/options, GET /api/fit/architecture, POST /api/fit, POST /api/scenarios/{name}/architectures.
 *
 * The draft survives a visit to the other tabs (module memory and sessionStorage); a reload keeps it too.
 */
import { html, useEffect, useMemo, useRef, useState } from "../../lib/preact.js";
import { air, downloadBlob, withScenario } from "../../lib/api.js";
import { navigate, setQuery } from "../../lib/router.js";
import { DASH, fmtNum, fmtSI, isNum, plural } from "../../lib/format.js";
import { useApp, useScenario } from "../../lib/store.js";
import { Plain, RemoveDocDialog, dseHref, plain, useScopeName } from "../../lib/airchitec.js";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  Details,
  EmptyState,
  ErrorPanel,
  Field,
  Icon,
  Input,
  Loading,
  NumberInput,
  Select,
  Spinner,
  InfoTip,
  confirm,
  cx,
  toast,
} from "../../lib/components.js";
import {
  DesignDiagram,
  SlowState,
  StatusMark,
  UcName,
  classLabel,
  durationText,
  fmtScore,
  getArchitecture,
  humanize,
  parseStart,
  patternLabel,
  roleLabel,
  statusOf,
  useProfile,
  useShared,
} from "./across_common.js";

const ID_RX = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const DRAFT_KEY = "veloarch.across.builder";
const enc = encodeURIComponent;
let memoryDraft = null;

function readDraft() {
  if (memoryDraft) return memoryDraft;
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    memoryDraft = raw ? JSON.parse(raw) : null;
  } catch {
    memoryDraft = null;
  }
  return memoryDraft;
}

function writeDraft(draft) {
  memoryDraft = draft;
  try {
    if (draft) window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    else window.sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // storage unavailable or full: the draft lasts for this page view only
  }
}

const safeId = (s) => String(s || "").replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^[^A-Za-z0-9]+/, "") || "my_architecture";
const opLabel = (o) => `${humanize(o.name)} · ${fmtNum(o.voltage_v)} V · ${fmtNum(o.frequency_ghz)} GHz`;
const platformDimLabel = (dm) => (dm.name === "l2" ? "Shared L2" : dm.name === "offchip_bandwidth" ? "Off-chip bandwidth" : humanize(dm.name));
/** Power in mW with 3 significant digits; large values in W or kW. */
const fmtPower = (mw) => (Math.abs(mw) < 1000 ? `${fmtNum(mw, 3)} mW` : fmtSI(mw / 1000, "W"));
const dimUnit = (dm) => (dm.unit && dm.unit !== "1" ? ` ${dm.unit}` : "");

function defaultStart(opt, draft) {
  if (draft && draft.start && parseStart(draft.start)) return draft.start;
  if (opt.examples && opt.examples.length) return `example:${opt.examples[0].id}`;
  const ready = Object.keys(opt.cores_of_uc || {});
  return `empty:${ready[0] || ""}`;
}

function startOptions(opt, ucs) {
  const ready = Object.keys(opt.cores_of_uc || {});
  const ucTitle = (id) => {
    const u = (ucs || []).find((x) => x.id === id);
    return u && u.name ? u.name : id;
  };
  const groups = [
    { label: "Best design of a use case", options: ready.map((id) => ({ value: `uc:${id}`, label: ucTitle(id) })) },
    { label: "Examples", options: (opt.examples || []).map((x) => ({ value: `example:${x.id}`, label: x.name || x.id })) },
  ];
  if ((opt.scenario_architectures || []).length) {
    groups.push({ label: "Saved in this scope", options: opt.scenario_architectures.map((x) => ({ value: `scenario:${x.id}`, label: x.name || x.id })) });
  }
  groups.push({ label: "Empty: core only", options: ready.map((id) => ({ value: `empty:${id}`, label: `With the cores of ${id}` })) });
  return groups.filter((g) => g.options.length);
}

// ------------------------------------------------------------------------------------------------ editor parts
function ComponentEditor({ comp, index, opt, card, onChange, onRemove, errors }) {
  const c = card(comp.pe_ref || comp.template_ref);
  const groups = useMemo(() => {
    const byClass = new Map();
    for (const x of opt.ai_cards || []) {
      const key = x.template ? "Compositions" : classLabel(x.class);
      if (!byClass.has(key)) byClass.set(key, []);
      byClass.get(key).push({ value: x.id, label: x.name || x.id });
    }
    return [...byClass.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, options]) => ({ label, options }));
  }, [opt]);
  const dims = ((c && c.dims) || []).filter((dm) => !dm.patterns || dm.patterns.includes(comp.integration));
  const peOptions = (c && c.pe_count_options) || [];
  const usesArray = comp.config && comp.config.rows !== undefined && comp.config.rows !== null;
  const dimValue = (dm) => {
    const v = (comp.config || {})[dm.key];
    return v === undefined || v === null ? "" : String(v);
  };
  return html`<div class="across-comp">
    <div class="across-comp-head">
      <span class="across-comp-id mono" data-tip="Instance name in the architecture">${comp.instance_id}</span>
      <span class="small muted truncate">${c ? classLabel(c.class || (c.template ? "composition" : "")) : "Unknown card"}</span>
      <span class="spacer"></span>
      <${Button} size="sm" variant="danger-ghost" icon="trash-2" onClick=${onRemove} ariaLabel=${`Remove ${comp.instance_id}`}>Remove</${Button}>
    </div>
    <div class="across-comp-grid">
      <${Field} label="IP card" class="across-span-2">
        <${Select} value=${comp.pe_ref || comp.template_ref} options=${groups} onChange=${(v) => onChange({ type: "card", value: v })} />
      </${Field}>
      <${Field} label="Integration">
        <${Select}
          value=${comp.integration}
          options=${((c && c.patterns) || [comp.integration]).map((p) => ({ value: p, label: patternLabel(p) }))}
          onChange=${(v) => onChange({ type: "pattern", value: v })}
        />
      </${Field}>
      <${Field} label="Count" error=${errors && errors.count}>
        <${NumberInput} value=${comp.count} integer min=${1} step=${1} onChange=${(v) => onChange({ type: "count", value: v })} />
      </${Field}>
      ${peOptions.length && !usesArray
        ? html`<${Field} label="Processing elements">
            <${Select}
              value=${comp.config && comp.config.pe_count}
              placeholder="The card's own"
              options=${peOptions.map((v) => ({ value: v, label: `${v} PEs` }))}
              onChange=${(v) => onChange({ type: "pe", value: v })}
            />
          </${Field}>`
        : null}
    </div>
    ${dims.length
      ? html`<${Details} summary="Design-space values" meta=${String(dims.filter((dm) => dimValue(dm) !== "").length || "Nominal")}>
          <div class="across-comp-grid">
            ${dims.map(
              (dm) => html`<${Field} key=${dm.name} label=${classLabel(dm.name)}>
                <${Select}
                  value=${dimValue(dm)}
                  options=${[
                    { value: "", label: `Nominal${dm.nominal !== null && dm.nominal !== undefined ? ` (${dm.nominal}${typeof dm.nominal === "number" ? dimUnit(dm) : ""})` : ""}` },
                    ...dm.values.map((v, k) => ({ value: String(v), label: (dm.labels && dm.labels[k]) || String(v) })),
                  ]}
                  onChange=${(v) => onChange({ type: "dim", dim: dm, value: v })}
                />
              </${Field}>`,
            )}
          </div>
        </${Details}>`
      : null}
  </div>`;
}

function FitList({ perUc, ucs, expanded, onToggle }) {
  return html`<ul class="across-fit-list" aria-label="Fit on each use case">
    ${perUc.map((e) => {
      const power = (e.margins || []).find((m) => m.constraint === "power");
      const open = expanded.has(e.uc_ref);
      return html`<li key=${e.uc_ref} class=${cx("across-fit-row", `is-${e.status === "fits" ? "fits" : e.status === "partial" ? "partial" : "nofit"}`)}>
        <div class="across-fit-main">
          <${UcName} uc=${e.uc_ref} ucs=${ucs} />
          <div class="across-fit-figures">
            <${StatusMark} status=${e.status} short />
            <span class="across-fit-num" data-tip="Fit score"><b>${fmtScore(e.fit_score)}</b></span>
            <span class="across-fit-num muted" data-tip="Power">${power && isNum(power.value) ? fmtPower(power.value) : DASH}</span>
          </div>
        </div>
        <div class="row row-wrap gap-8">
          ${!e.passes_hard_filters && (e.failed_filters || []).length
            ? html`<p class="across-fit-filters" data-tip=${e.failed_filters.map((f) => plain(f)).join("\n")}>
                <${Icon} name="circle-x" size=${13} />Fails ${plural(e.failed_filters.length, "hard filter")}
              </p>`
            : null}
          ${e.explanation
            ? html`<button type="button" class="link-btn small" aria-expanded=${open ? "true" : "false"} onClick=${() => onToggle(e.uc_ref)}>${open ? "Hide why" : "Why"}</button>`
            : null}
        </div>
        ${e.explanation && open ? html`<p class="across-fit-why is-open"><${Plain} t=${e.explanation} /></p>` : null}
        ${e.minimal_change
          ? html`<div class="across-change is-small"><${Icon} name="wand-sparkles" size=${14} /><p><b>Smallest change:</b> <${Plain} t=${e.minimal_change} /></p></div>`
          : null}
      </li>`;
    })}
  </ul>`;
}

// ------------------------------------------------------------------------------------------------ builder
export function Builder({ scenario, rev, base, query, ucs }) {
  const { info } = useApp();
  const { needScenario, bump } = useScenario();
  const scope = useScopeName(scenario);
  const profile = useProfile();
  const options = useShared(`options|${scenario}|${rev}`, () => air.get(withScenario("/api/fit/options", scenario)), { group: `options|${scenario}` });
  const opt = options.data;

  const initial = useRef(readDraft());
  const [arch, setArch] = useState(() => (initial.current && initial.current.arch) || null);
  const [startFns, setStartFns] = useState(() => (initial.current && initial.current.startFns) || []);
  const [keepFns, setKeepFns] = useState(() => !!(initial.current && initial.current.keepFns));
  const [dirty, setDirty] = useState(() => !!(initial.current && initial.current.dirty));
  const [loadedStart, setLoadedStart] = useState(() => (initial.current && initial.current.arch ? initial.current.start : null));
  const [diagramUc, setDiagramUc] = useState(() => (initial.current && initial.current.diagramUc) || null);
  const [startState, setStartState] = useState({ state: "idle" });
  const [fit, setFit] = useState({ result: null, busy: false, minimal: false, error: null, startedAt: null });
  const [expanded, setExpanded] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [startNonce, setStartNonce] = useState(0);
  const [pickerKey, setPickerKey] = useState(0);
  const startSeq = useRef(0);
  const fitSeq = useRef(0);

  const fromQuery = query.get("from");
  const start = fromQuery && parseStart(fromQuery) ? fromQuery : opt ? defaultStart(opt, initial.current) : null;
  const startInfo = parseStart(start);
  const ready = opt ? Object.keys(opt.cores_of_uc || {}) : [];

  // keep the address in step with the starting point
  useEffect(() => {
    if (start && start !== fromQuery) setQuery({ from: start });
  }, [start, fromQuery]);

  // load the starting architecture whenever the starting point changes
  useEffect(() => {
    if (!opt || !start || start === loadedStart) return undefined;
    const f = parseStart(start);
    const mine = ++startSeq.current;
    if (f.source === "empty") {
      const uc = f.id && opt.cores_of_uc[f.id] ? f.id : ready[0];
      const platform = (uc && opt.platform_of_uc[uc]) || ((opt.platforms || []).find((p) => !p.unusable) || opt.platforms[0] || {}).id;
      setArch({
        kind: "architecture",
        schema_version: info && info.airchitec ? info.airchitec.schema_version : undefined,
        id: "my_architecture",
        name: "My architecture",
        origin: "user",
        platform_ref: platform,
        cores: (uc && opt.cores_of_uc[uc]) || [],
        components: [],
        functions: [],
      });
      setStartFns([]);
      setKeepFns(false);
      setDirty(false);
      setLoadedStart(start);
      if (uc) setDiagramUc(uc);
      setStartState({ state: "idle" });
      return undefined;
    }
    setStartState({ state: "loading", startedAt: Date.now(), source: f.source, id: f.id });
    getArchitecture(scenario, rev, f.source, f.id).then(
      (a) => {
        if (mine !== startSeq.current) return;
        const saved = f.source === "scenario";
        setArch({
          ...a,
          id: saved ? a.id : safeId(`${a.id}_user`),
          name: saved ? a.name : `${a.name} (edited)`,
          origin: "user",
          mappings: [],
        });
        setStartFns(a.functions || []);
        setKeepFns(a.origin === "user");
        setDirty(false);
        setLoadedStart(start);
        if (f.source === "uc") setDiagramUc(f.id);
        setStartState({ state: "idle" });
      },
      (err) => mine === startSeq.current && setStartState({ state: "error", error: err, source: f.source, id: f.id }),
    );
    return () => {
      startSeq.current += 1;
    };
  }, [start, loadedStart, !!opt, startNonce]);

  // the architecture document sent to the engine: no mappings; pinned functions only when kept and still valid
  const doc = useMemo(() => {
    if (!arch) return null;
    const ids = new Set(["host", ...(arch.components || []).map((c) => c.instance_id), ...(arch.cores || []).map((c) => `core:${c.role}`)]);
    const okRef = (r) => !r || ids.has(r) || [...ids].some((i) => r.startsWith(`${i}.`));
    return {
      ...arch,
      mappings: [],
      functions: keepFns ? startFns.filter((f) => okRef(f.instance_id) && okRef(f.helper_instance_id)) : [],
    };
  }, [arch, keepFns, startFns]);
  const docKey = doc ? JSON.stringify(doc) : "";

  const errors = useMemo(() => {
    const e = { comps: {} };
    if (!arch) return e;
    if (!arch.id) e.id = "Enter an id.";
    else if (!ID_RX.test(arch.id)) e.id = "Use letters, digits, “_”, “.” and “-”; start with a letter or digit.";
    if (!String(arch.name || "").trim()) e.name = "Enter a name.";
    (arch.components || []).forEach((c, i) => {
      if (!Number.isInteger(c.count) || c.count < 1) e.comps[i] = { count: "Enter a whole number of at least 1." };
    });
    return e;
  }, [arch]);
  const valid = !!arch && !errors.id && !errors.name && !Object.keys(errors.comps).length;
  const diagramFor = diagramUc && ready.includes(diagramUc) ? diagramUc : (startInfo && ready.includes(startInfo.id) ? startInfo.id : ready[0]) || null;

  // remember the draft across tab visits and reloads
  useEffect(() => {
    if (!arch || !loadedStart) return;
    writeDraft({ start: loadedStart, arch, startFns, keepFns, dirty, diagramUc });
  }, [arch, startFns, keepFns, dirty, diagramUc, loadedStart]);

  // live fit (debounced); minimal changes on demand. A newer request always wins.
  const docRef = useRef(doc);
  docRef.current = doc;
  const runFit = (minimal) => {
    if (!docRef.current) return;
    const mine = ++fitSeq.current;
    setFit((s) => ({ ...s, busy: true, minimal, error: null, startedAt: Date.now() }));
    air
      .post("/api/fit", { scenario, architecture: docRef.current, minimal_change: minimal, diagram_uc: diagramFor })
      .then(
        (r) => mine === fitSeq.current && setFit({ result: r, busy: false, minimal: false, error: null, startedAt: null, withMinimal: minimal }),
        (err) => mine === fitSeq.current && setFit((s) => ({ ...s, busy: false, minimal: false, error: err })),
      );
  };
  useEffect(() => {
    if (!doc || !valid) return undefined;
    const t = window.setTimeout(() => runFit(false), 450);
    return () => window.clearTimeout(t);
  }, [docKey, scenario, diagramFor, valid]);
  useEffect(
    () => () => {
      fitSeq.current += 1;
      startSeq.current += 1;
    },
    [],
  );

  // ---------------------------------------------------------------------------------------------- edits
  const edit = (fn) => {
    setArch((a) => (a ? fn(a) : a));
    setDirty(true);
  };
  const card = (id) =>
    (opt.ai_cards || []).find((c) => c.id === id) || (opt.nonai_cards || []).find((c) => c.id === id) || (opt.excluded_cards || []).find((c) => c.id === id);
  const aiIds = useMemo(() => new Set(((opt && opt.ai_cards) || []).map((c) => c.id)), [opt]);
  const isAI = (c) => !!c.template_ref || aiIds.has(c.pe_ref);
  const excluded = (id) => ((opt && opt.excluded_cards) || []).find((c) => c.id === id);

  const configForPattern = (comp, pattern) => {
    const cfg = { ...(comp.config || {}) };
    const c = card(comp.pe_ref || comp.template_ref);
    for (const dm of (c && c.dims) || []) {
      if (dm.patterns && !dm.patterns.includes(pattern)) for (const k of dm.keys || [dm.key]) delete cfg[k];
    }
    return cfg;
  };
  const changeComp = (i, change) =>
    edit((a) => ({
      ...a,
      components: a.components.map((comp, k) => {
        if (k !== i) return comp;
        if (change.type === "card") {
          const c = card(change.value);
          const next = {
            instance_id: comp.instance_id,
            count: comp.count,
            integration: (c.patterns || [])[0],
            config: (c.pe_count_options || []).length ? { pe_count: c.pe_count_options[0] } : {},
          };
          return c.template ? { ...next, template_ref: c.id } : { ...next, pe_ref: c.id };
        }
        if (change.type === "pattern") return { ...comp, integration: change.value, config: configForPattern(comp, change.value) };
        if (change.type === "count") return { ...comp, count: change.value };
        if (change.type === "pe") return { ...comp, config: { ...(comp.config || {}), pe_count: change.value } };
        if (change.type === "dim") {
          const dm = change.dim;
          const cfg = { ...(comp.config || {}) };
          const val = dm.values.find((x) => String(x) === change.value);
          if (dm.name === "pe_array") {
            // a square PE array replaces the PE-count option (rows × cols)
            for (const k of dm.keys || ["rows", "cols"]) delete cfg[k];
            if (change.value === "") {
              const opts = (card(comp.pe_ref || comp.template_ref) || {}).pe_count_options || [];
              if (opts.length) cfg.pe_count = opts[Math.floor(opts.length / 2)];
            } else {
              for (const k of dm.keys || ["rows", "cols"]) cfg[k] = val;
              delete cfg.pe_count;
            }
          } else if (change.value === "") delete cfg[dm.key];
          else cfg[dm.key] = val;
          return { ...comp, config: cfg };
        }
        return comp;
      }),
    }));
  const removeComp = (i) => edit((a) => ({ ...a, components: a.components.filter((_, k) => k !== i) }));
  const addAI = () =>
    edit((a) => {
      const c0 = opt.ai_cards[0];
      let n = 1;
      while (a.components.some((c) => c.instance_id === `acc${n > 1 ? n : ""}`)) n += 1;
      const comp = {
        instance_id: `acc${n > 1 ? n : ""}`,
        count: 1,
        integration: (c0.patterns || [])[0],
        config: (c0.pe_count_options || []).length ? { pe_count: c0.pe_count_options[0] } : {},
      };
      return { ...a, components: [...a.components, c0.template ? { ...comp, template_ref: c0.id } : { ...comp, pe_ref: c0.id }] };
    });
  const toggleNonAI = (id, on) =>
    edit((a) => {
      if (!on) return { ...a, components: a.components.filter((c) => c.pe_ref !== id) };
      const c = card(id);
      return {
        ...a,
        components: [...a.components, { instance_id: `fn_${id.replace(/[^A-Za-z0-9_-]/g, "_")}`, pe_ref: id, count: 1, integration: (c.patterns || [])[0], config: {} }],
      };
    });
  const setNonAIPattern = (id, pattern) =>
    edit((a) => ({ ...a, components: a.components.map((c) => (c.pe_ref === id ? { ...c, integration: pattern } : c)) }));

  const opComps = arch ? arch.components.filter((c) => isAI(c) && c.integration !== "in_core") : [];
  const common = (key) => {
    if (!opComps.length) return "";
    const vals = [...new Set(opComps.map((c) => (c.config || {})[key] ?? ""))];
    return vals.length === 1 ? vals[0] : null;
  };
  const setAll = (key, v) =>
    edit((a) => ({
      ...a,
      components: a.components.map((c) => {
        if (!(isAI(c) && c.integration !== "in_core")) return c;
        const cfg = { ...(c.config || {}) };
        if (v === "") delete cfg[key];
        else cfg[key] = v;
        return { ...c, config: cfg };
      }),
    }));
  const setCoreOp = (v) =>
    edit((a) => ({
      ...a,
      cores: a.cores.map((c, k) => {
        if (k) return c;
        const x = { ...c };
        if (v) x.operating_point = v;
        else delete x.operating_point;
        return x;
      }),
    }));
  const setPlatform = (id) =>
    edit((a) => {
      const np = opt.platforms.find((p) => p.id === id);
      const pc = { ...(a.platform_config || {}) };
      for (const dm of (np && np.dims) || []) if (dm.why_not) for (const k of dm.keys || [dm.key]) delete pc[k];
      const next = { ...a, platform_ref: id, platform_config: pc };
      if (!Object.keys(pc).length) delete next.platform_config;
      return next;
    });
  const setPlatformValue = (dm, v) =>
    edit((a) => {
      const pc = { ...(a.platform_config || {}) };
      if (v === "") delete pc[dm.key];
      else pc[dm.key] = dm.values.find((x) => String(x) === v);
      const next = { ...a, platform_config: pc };
      if (!Object.keys(pc).length) delete next.platform_config;
      return next;
    });

  // ---------------------------------------------------------------------------------------------- actions
  const chooseStart = async (value) => {
    if (value === start) return;
    if (dirty) {
      const ok = await confirm({
        title: "Discard your changes?",
        message: "Starting from another architecture replaces the one you are editing. Your changes are lost unless you save or download it first.",
        confirmLabel: "Discard and switch",
        danger: true,
      });
      if (!ok) {
        setPickerKey((k) => k + 1); // the native select already shows the refused choice: draw it again
        return;
      }
    }
    setFit({ result: null, busy: false, minimal: false, error: null, startedAt: null });
    setQuery({ from: value });
  };

  const save = async () => {
    if (!doc || !valid) return;
    const target = await needScenario("Architectures are kept in a study's data, never in the read-only base data. Open or create a study to save this one.");
    if (!target) return;
    setSaving(true);
    setSaveError(null);
    try {
      const targetOptions = target === scenario && opt ? opt : await air.get(withScenario("/api/fit/options", target));
      const exists = (targetOptions.scenario_architectures || []).some((x) => x.id === doc.id);
      if (exists) {
        const ok = await confirm({
          title: "Replace the saved architecture?",
          message: `An architecture with the id “${doc.id}” is already saved there. Saving replaces it.`,
          confirmLabel: "Replace",
          danger: true,
        });
        if (!ok) return;
      }
      const savedDoc = await air.post(`/api/scenarios/${enc(target)}/architectures`, { architecture: doc });
      bump();
      setDirty(false);
      const next = `scenario:${savedDoc.id || doc.id}`;
      setLoadedStart(next);
      setQuery({ from: next });
      toast.success(`“${savedDoc.name || doc.name}” is saved. It now appears in the fit matrix.`, {
        action: { label: "Show the matrix", onClick: () => navigate(`${base}/overview`) },
      });
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const downloadJson = () => {
    const body = fit.result && fit.result.architecture ? fit.result.architecture : doc;
    downloadBlob(`${JSON.stringify(body, null, 2)}\n`, `${safeId(doc.id)}.json`, "application/json");
  };

  // ---------------------------------------------------------------------------------------------- states
  if (!opt && options.error) {
    return html`<${ErrorPanel} title="The builder could not load its choices" error=${options.error} onRetry=${() => options.reload()} />`;
  }
  if (!opt) {
    return html`<${SlowState}
      title="Preparing the builder"
      stage="Reading the IP cards, platforms and use cases"
      startedAt=${options.startedAt}
      note="The first time takes longer; later visits are instant."
    />`;
  }
  if (!(opt.ai_cards || []).length && !ready.length) {
    return html`<${EmptyState}
      icon="pencil-ruler"
      title="Nothing to build with"
      action=${html`<${Button} href=${dseHref.usecases()} icon="target">Open use cases</${Button}>`}
    />`;
  }

  const startPicker = html`<${Card}
    title=${html`Starting point<${InfoTip} text=${`Load an architecture to edit; you can change everything afterwards.${(opt.skipped_examples || []).length ? ` ${plural(opt.skipped_examples.length, "example")} ${opt.skipped_examples.length === 1 ? "is" : "are"} not offered: ${opt.skipped_examples.length === 1 ? "it uses" : "they use"} IP cards hidden in this scope.` : ""}`} />`}
  >
    <div class="stack gap-12">
      <${Field} label="Start from">
        <${Select} key=${pickerKey} value=${start} options=${startOptions(opt, ucs)} onChange=${chooseStart} />
      </${Field}>
      ${startInfo && startInfo.source === "scenario" && arch && loadedStart === start && startState.state === "idle"
        ? html`<div class="row row-wrap gap-8">
            <span class="small muted">Saved in ${scope.name}.</span>
            <${Button} size="sm" variant="danger-ghost" icon="trash-2" onClick=${() => setRemoving(true)}>Remove it</${Button}>
          </div>`
        : null}
    </div>
  </${Card}>`;

  if (startState.state === "error") {
    return html`<div class="stack gap-16">
      ${startPicker}
      <${ErrorPanel} title="The starting architecture could not be loaded" error=${startState.error} onRetry=${() => setStartNonce((n) => n + 1)}>
        <div class="mt-8">
          <${Button} size="sm" variant="ghost" onClick=${() => setQuery({ from: defaultStart(opt, null) })}>${(opt.examples || []).length ? "Start from an example instead" : "Start empty instead"}</${Button}>
        </div>
      </${ErrorPanel}>
    </div>`;
  }
  if (!arch || startState.state === "loading") {
    const fallback = (opt.examples || []).length ? `example:${opt.examples[0].id}` : `empty:${(startInfo && startInfo.id) || ready[0] || ""}`;
    return html`<div class="stack gap-16">
      ${startPicker}
      ${startState.state === "loading" && startInfo && startInfo.source === "uc"
        ? html`<${SlowState}
            title=${`Finding the best design of ${startInfo.id}`}
            stage="Exploring the use case"
            startedAt=${startState.startedAt}
            note=${`Takes ${durationText("start", profile)} the first time.`}
            actions=${html`<${Button} size="sm" onClick=${() => chooseStart(fallback)}>${fallback.startsWith("example") ? "Start from an example" : "Start empty"}</${Button}>`}
          />`
        : html`<${Loading} label="Loading the architecture…" />`}
    </div>`;
  }

  const plat = (opt.platforms || []).find((p) => p.id === arch.platform_ref);
  const aiComps = arch.components.map((c, i) => [c, i]).filter(([c]) => isAI(c));
  const excludedComps = arch.components.map((c, i) => [c, i]).filter(([c]) => !isAI(c) && excluded(c.pe_ref));
  const nonai = [...(opt.nonai_cards || [])].sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
  const aiOp = common("op");
  const aiGate = common("clock_gating");
  const coreOp = (arch.cores[0] && arch.cores[0].operating_point) || "";
  const per = (fit.result && fit.result.report && fit.result.report.per_uc) || [];
  const counts = { fits: 0, partial: 0, "does not fit": 0 };
  per.forEach((e) => {
    counts[e.status] = (counts[e.status] || 0) + 1;
  });
  const keptFns = doc ? doc.functions.length : 0;
  const diagram = fit.result && fit.result.diagram;

  return html`<div class="stack gap-16">
    <div class="across-builder">
      <div class="across-builder-main stack gap-16">
        ${startPicker}

        <${Card} title="Architecture">
          <div class="stack gap-16">
            <${Field} label="Name" required error=${errors.name}>
              <${Input} value=${arch.name} onChange=${(v) => edit((a) => ({ ...a, name: v }))} />
            </${Field}>
            <div class="form-grid">
              <${Field} label="Platform" hint=${plat && plat.unusable ? plain(plat.unusable) : null}>
                <${Select}
                  value=${arch.platform_ref}
                  options=${(opt.platforms || []).map((p) => ({
                    value: p.id,
                    label: `${plain(p.name || p.id)}${p.unusable ? " (not usable)" : ""}`,
                    disabled: !!p.unusable && p.id !== arch.platform_ref,
                  }))}
                  onChange=${setPlatform}
                />
              </${Field}>
              <${Field} label="Cores">
                <${Select}
                  value=""
                  placeholder="Take the cores of a use case…"
                  options=${ready.map((id) => ({ value: id, label: id }))}
                  onChange=${(uc) => edit((a) => ({ ...a, cores: opt.cores_of_uc[uc] || [] }))}
                />
              </${Field}>
            </div>
            <div class="across-cores">
              ${arch.cores.length
                ? arch.cores.map(
                    (c) => html`<div key=${c.role} class="across-core">
                      <${Icon} name="cpu" size=${14} />
                      <span><b>${roleLabel(c.role)}</b>${c.pe_ref ? html`<span class="muted"> · ${c.pe_ref}</span>` : null}</span>
                      <span class="muted small">${plural(((c.isa && c.isa.value) || []).length, "ISA item")}</span>
                    </div>`,
                  )
                : html`<span class="small muted">No cores yet</span>`}
            </div>
            <${Details} summary="Advanced" open=${!!errors.id}>
              <${Field} label=${html`Id<${InfoTip} text="Saving under an existing id replaces that architecture." />`} required error=${errors.id}>
                <${Input} value=${arch.id} mono onChange=${(v) => edit((a) => ({ ...a, id: v.trim() }))} />
              </${Field}>
            </${Details}>
          </div>
        </${Card}>

        <${Card}
          title=${html`AI components<${InfoTip} text="Accelerators and in-core extensions for the neural-network work." />`}
          actions=${html`<${Button} size="sm" icon="plus" disabled=${!(opt.ai_cards || []).length} onClick=${addAI}>Add component</${Button}>`}
        >
          ${aiComps.length
            ? html`<div class="stack gap-12">
                ${aiComps.map(
                  ([c, i]) => html`<${ComponentEditor}
                    key=${c.instance_id}
                    comp=${c}
                    index=${i}
                    opt=${opt}
                    card=${card}
                    errors=${errors.comps[i]}
                    onChange=${(change) => changeComp(i, change)}
                    onRemove=${() => removeComp(i)}
                  />`,
                )}
              </div>`
            : html`<${EmptyState}
                compact
                bare
                icon="cpu"
                title="No AI component"
              />`}
        </${Card}>

        <${Card} title="More settings" class="across-more">
          <${Details} summary=${html`Operating points and platform values<${InfoTip} text="Unset values are the nominal ones; the fit evaluates the design at these values." />`}>
          <div class="form-grid">
            <${Field} label="AI engines' operating point" hint=${opComps.length ? (aiOp === null ? "The engines use different points; choosing one sets all." : null) : "No accelerator outside the core carries an operating point."}>
              <${Select}
                value=${aiOp === null ? "__mixed" : aiOp}
                disabled=${!opComps.length}
                options=${[
                  ...(aiOp === null ? [{ value: "__mixed", label: "Mixed", disabled: true }] : []),
                  { value: "", label: "Nominal (each engine's own point)" },
                  ...(opt.operating_points || []).map((o) => ({ value: o.name, label: opLabel(o) })),
                ]}
                onChange=${(v) => setAll("op", v)}
              />
            </${Field}>
            <${Field} label="AI engines' clock gating">
              <${Select}
                value=${aiGate === null ? "__mixed" : aiGate}
                disabled=${!opComps.length}
                options=${[
                  ...(aiGate === null ? [{ value: "__mixed", label: "Mixed", disabled: true }] : []),
                  ...(opt.clock_gating || []).map((g) => ({
                    value: g.name === opt.clock_gating_default ? "" : g.name,
                    label: `${humanize(g.label || g.name)}${g.name === opt.clock_gating_default ? " (default)" : ""}`,
                  })),
                ]}
                onChange=${(v) => setAll("clock_gating", v)}
              />
            </${Field}>
            <${Field} label="Core domain's operating point">
              <${Select}
                value=${coreOp}
                disabled=${!arch.cores.length}
                options=${[
                  { value: "", label: "Nominal (the host's stated clock)" },
                  ...(opt.operating_points || []).map((o) => ({ value: o.name, label: opLabel(o) })),
                ]}
                onChange=${setCoreOp}
              />
            </${Field}>
            ${((plat && plat.dims) || []).map(
              (dm) => html`<${Field} key=${dm.key} label=${platformDimLabel(dm)} hint=${dm.why_not ? plain(dm.why_not) : null}>
                <${Select}
                  value=${String((arch.platform_config || {})[dm.key] ?? "")}
                  disabled=${!!dm.why_not}
                  options=${[
                    { value: "", label: `Platform value${dm.nominal !== null && dm.nominal !== undefined ? ` (${fmtNum(dm.nominal)}${dimUnit(dm)})` : ""}` },
                    ...dm.values.map((v, k) => ({ value: String(v), label: (dm.labels && dm.labels[k]) || String(v) })),
                  ]}
                  onChange=${(v) => setPlatformValue(dm, v)}
                />
              </${Field}>`,
            )}
          </div>
          </${Details}>

          <${Details}
            summary=${html`Non-AI hardware<${InfoTip} text="Security, safety, networking and monitoring IPs that realise functions in hardware." />`}
            meta=${`${nonai.filter((x) => arch.components.some((c) => c.pe_ref === x.id)).length} selected`}
            open=${excludedComps.length > 0}
          >
          <div class="stack gap-12">
            <div class="across-nonai">
              ${nonai.map((x) => {
                const comp = arch.components.find((c) => c.pe_ref === x.id);
                return html`<div key=${x.id} class=${cx("across-nonai-item", comp && "is-on")}>
                  <span data-tip=${`${classLabel(x.class)} · ${x.id}`}>
                    <${Checkbox} checked=${!!comp} onChange=${(on) => toggleNonAI(x.id, on)} label=${x.name || x.id} />
                  </span>
                  ${comp && (x.patterns || []).length > 1
                    ? html`<${Select}
                        size="sm"
                        value=${comp.integration}
                        aria-label=${`Integration of ${x.name || x.id}`}
                        options=${x.patterns.map((p) => ({ value: p, label: patternLabel(p) }))}
                        onChange=${(p) => setNonAIPattern(x.id, p)}
                      />`
                    : null}
                </div>`;
              })}
            </div>
            ${excludedComps.map(
              ([c, i]) => html`<${Callout}
                key=${c.instance_id}
                kind="warning"
                title=${`${(excluded(c.pe_ref) || {}).name || c.pe_ref} is not evaluated`}
                actions=${html`<${Button} size="sm" onClick=${() => removeComp(i)}>Remove it</${Button}>`}
              ><${Plain} t=${(excluded(c.pe_ref) || {}).reason} /></${Callout}>`,
            )}
            ${(opt.excluded_cards || []).length
              ? html`<p class="small muted">Not offered (no cost model): ${opt.excluded_cards.map((x) => x.name || x.id).join(", ")}.</p>`
              : null}
          </div>
          </${Details}>

          <${Details} summary=${html`Functions<${InfoTip} text="Where each required function runs: in hardware or in software." />`} meta=${keepFns ? "Kept" : "Engine assigns"}>
          <${Checkbox}
            checked=${keepFns}
            disabled=${!startFns.length}
            onChange=${(v) => {
              setKeepFns(v);
              setDirty(true);
            }}
            label="Keep the starting design's function assignments"
            description=${startFns.length
              ? `${plural(startFns.length, "assignment")}${keepFns ? `, ${keptFns} still apply` : ""}`
              : "None in the starting design"}
          />
          </${Details}>
        </${Card}>

      </div>

      <aside class="across-builder-side stack gap-16">
        <div class="across-save">
          <div class="across-save-text">
            <span class="across-save-name truncate" data-tip=${arch.name}>${arch.name || "Untitled architecture"}</span>
            <span class="small muted">${dirty
              ? "Unsaved changes"
              : startInfo && startInfo.source === "scenario"
                ? `Saved in ${scope.name}`
                : scope.base
                  ? "Not saved · saving needs a study"
                  : "Not saved yet"}</span>
          </div>
          <div class="across-save-actions">
            <${Button} variant="primary" icon="save" loading=${saving} disabled=${!valid} onClick=${save}>Save</${Button}>
            <${Button} icon="download" disabled=${!doc} onClick=${downloadJson} title="Download the architecture as JSON">JSON</${Button}>
          </div>
        </div>
        ${saveError ? html`<${ErrorPanel} title="The architecture could not be saved" error=${saveError} onRetry=${save} />` : null}
        <${Card}
          title=${html`Fit on every use case<${InfoTip} text="Updates as you edit." />`}
          actions=${fit.busy && !fit.minimal ? html`<${Spinner} size=${14} label="Updating" />` : null}
          footer=${per.length
            ? html`<div class="across-side-foot">
                <${Button}
                  icon="wand-sparkles"
                  loading=${fit.busy && fit.minimal}
                  disabled=${fit.busy || !valid || !per.some((e) => e.status !== "fits")}
                  onClick=${() => runFit(true)}
                  title=${`The smallest change for each use case it does not fit. Takes ${durationText("minimal", profile)}.`}
                >Find minimal changes</${Button}>
                ${per.some((e) => e.status !== "fits") ? null : html`<span class="small muted">Fits every use case.</span>`}
              </div>`
            : null}
        >
          <div class="stack gap-12">
            ${!valid
              ? html`<${Callout} kind="warning" title="Fix the highlighted fields" />`
              : fit.error
                ? html`<${ErrorPanel} title="The fit could not be computed" error=${fit.error} onRetry=${() => runFit(false)} />`
                : null}
            ${fit.minimal && fit.busy
              ? html`<${SlowState}
                  title="Searching the smallest changes"
                  stage="Trying combinations for each use case that does not fit"
                  startedAt=${fit.startedAt}
                  note=${`Takes ${durationText("minimal", profile)}.`}
                />`
              : null}
            ${per.length
              ? html`<div class="across-fit-summary">
                    ${Object.entries(counts).map(([s, n]) => html`<span key=${s} class="across-fit-count"><${Icon} name=${statusOf(s).icon} size=${14} /><b>${n}</b> ${statusOf(s).label.toLowerCase()}</span>`)}
                  </div>
                  <${Loading} loading=${fit.busy && !fit.minimal}>
                    <${FitList}
                      perUc=${per}
                      ucs=${ucs}
                      expanded=${expanded}
                      onToggle=${(uc) => {
                        const next = new Set(expanded);
                        if (next.has(uc)) next.delete(uc);
                        else next.add(uc);
                        setExpanded(next);
                      }}
                    />
                  </${Loading}>`
              : !fit.error && valid
                ? html`<${Spinner} label="Computing the fit…" />`
                : null}
          </div>
        </${Card}>
      </aside>
    </div>

    <${Card}
      title=${html`Block diagram<${InfoTip} text="The architecture as a fixed design running one use case's workloads." />`}
      actions=${html`<div class="across-diagram-pick">
        <${Select}
          size="sm"
          value=${diagramFor}
          aria-label="Use case for the block diagram"
          options=${ready.map((id) => ({ value: id, label: id }))}
          onChange=${(v) => {
            setDiagramUc(v);
          }}
        />
      </div>`}
    >
      ${diagram && diagram.svg
        ? html`<${Loading} loading=${fit.busy && !fit.minimal}><${DesignDiagram} diagram=${diagram} name=${`${doc.name || doc.id} on ${diagram.uc}`} /></${Loading}>`
        : diagram && diagram.error
          ? html`<${Callout} kind="warning" title="No diagram for this use case"><${Plain} t=${diagram.error} /></${Callout}>`
          : fit.busy || (valid && !fit.error)
            ? html`<${Spinner} label="Drawing the diagram…" />`
            : html`<p class="small muted">The diagram appears with the fit.</p>`}
    </${Card}>

    <${RemoveDocDialog}
      open=${removing}
      kind="architecture"
      id=${startInfo && startInfo.source === "scenario" ? startInfo.id : null}
      name=${arch.name}
      onClose=${() => setRemoving(false)}
      onDone=${() => {
        setRemoving(false);
        writeDraft(null);
        setLoadedStart(null);
        setQuery({ from: (opt.examples || []).length ? `example:${opt.examples[0].id}` : `empty:${ready[0] || ""}` });
      }}
    />
  </div>`;
}

