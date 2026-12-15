// Library › Use cases › New / Edit / Duplicate (#/library/usecases/new[?from=<uc>], #/library/usecases/<uc>/edit):
// describe a use case step by step (identity, heat map, ISA, specifications, workloads, review). The answers form the
// register the exploration engine derives the use-case profile from; the panel "What the engine derives" shows the
// derived classes, budgets, needs, filters and objective weights live (POST …/ucs/check, debounced). Saved in the
// data of the open study (POST …/ucs); the base data never changes. Drafts survive a reload (sessionStorage).
import { html, useEffect, useMemo, useRef, useState } from "../../lib/preact.js";
import { air, errorMessage, withScenario } from "../../lib/api.js";
import { navigate } from "../../lib/router.js";
import { DASH, fmtNum, fmtPct, isNum, plural } from "../../lib/format.js";
import { useApp, useScenario } from "../../lib/store.js";
import { plain, plainOr } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  Drawer,
  EmptyState,
  ErrorPanel,
  Field,
  Icon,
  IconButton,
  InfoTip,
  Input,
  KeyValue,
  Loading,
  Menu,
  NumberInput,
  PageHeader,
  Select,
  Spinner,
  Table,
  Textarea,
  confirm,
  cx,
  icon,
  toast,
  useMediaQuery,
} from "../../lib/components.js";
import { CritBars, ucHref, valueWords, words } from "./uc_common.js";

const enc = encodeURIComponent;
const WRITE_REASON = "Use cases are described in the data of a study, never in the base data.";
const STEPS = [
  { id: "identity", label: "Identity" },
  { id: "heatmap", label: "Heat map" },
  { id: "isa", label: "Instruction set" },
  { id: "specs", label: "Specifications" },
  { id: "workloads", label: "Workloads" },
  { id: "review", label: "Review and save" },
];
const SPEC_KINDS = [
  { value: "filter", label: "Hard filter", text: "A design that fails it is left out: for example the instruction set of a core, or the precisions or interfaces of an accelerator." },
  { value: "preference", label: "Preference", text: "Recorded in the profile and its report; it does not remove designs." },
  { value: "need", label: "Function need", text: "A function the use case needs, beyond AI; a throughput target is checked by the function model." },
  { value: "constraint", label: "Constraint", text: "A minimum safety level (ASIL) or a required DMA subsystem. A minimum ASIL raises the safety level of the safety needs." },
  { value: "qualitative", label: "Qualitative", text: "Text only: kept as written and not interpreted." },
];
const ROW_DEFAULTS = {
  title: "",
  text: "",
  subject: "",
  op: "",
  value: "",
  function: "",
  need_kind: "required",
  targets: {},
  tunit: "",
  constraint_name: "",
  constraint_value: "",
};

// ------------------------------------------------------------------------------------------------ storage
const session = {
  get(key) {
    try {
      const v = window.sessionStorage.getItem(key);
      return v ? JSON.parse(v) : null;
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // storage unavailable: the draft lasts for this page only
    }
  },
  remove(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

// ------------------------------------------------------------------------------------------------ register <-> draft
function freshDraft(vocab) {
  return {
    id: vocab.next_id || "",
    name: "",
    description: "",
    owner: "",
    status: (vocab.statuses || [])[0] || "draft",
    platform_ref: ((vocab.platforms || [])[0] || {}).id || "",
    heatmap: (vocab.dimensions || []).map((d) => ({ key: d.key, weighting: 1, position: null, values: null })),
    isa: { base: (vocab.base_isas || []).slice(1, 2), required: [], preferred: [] },
    specifications: [],
    workloads: [],
  };
}

function fromSpec(spec, vocab) {
  const byKey = Object.fromEntries((spec.heatmap || []).map((h) => [h.key, h]));
  return {
    ...spec,
    heatmap: (vocab.dimensions || []).map((d) => {
      const h = byKey[d.key] || {};
      return { key: d.key, weighting: h.weighting ?? 1, position: h.position ?? null, values: h.values ?? null };
    }),
    isa: { base: [], required: [], preferred: [], ...(spec.isa || {}) },
    specifications: (spec.specifications || []).map((s) => ({
      ...ROW_DEFAULTS,
      ...s,
      tunit: (s.targets && s.targets.throughput && s.targets.throughput.unit) || "",
    })),
    workloads: (spec.workloads || []).map((w) => ({ rationale: "", ...w })),
  };
}

const present = (v) => v !== undefined && v !== null && v !== "";
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => present(v)));

function toSpec(d, schemaVersion) {
  const spec = {
    kind: "uc_spec",
    schema_version: d.schema_version || schemaVersion,
    id: d.id,
    name: d.name,
    description: d.description || "",
    owner: d.owner || "",
    status: d.status,
    platform_ref: d.platform_ref,
    heatmap: d.heatmap.map((h) =>
      clean({
        key: h.key,
        weighting: isNum(h.weighting) ? h.weighting : 1,
        position: h.values ? null : h.position,
        values: h.values || null,
      }),
    ),
    isa: d.isa,
    specifications: d.specifications.map((s) => {
      const base = { spec_id: s.spec_id, kind: s.kind, title: s.title, text: s.text };
      if (s.kind === "filter" || s.kind === "preference") Object.assign(base, { subject: s.subject, op: s.op, value: s.value });
      if (s.kind === "need") {
        const t = s.targets && s.targets.throughput;
        Object.assign(base, { function: s.function, need_kind: s.need_kind, targets: t && isNum(t.value) ? { throughput: t } : null });
      }
      if (s.kind === "constraint") Object.assign(base, { constraint_name: s.constraint_name, constraint_value: s.constraint_value });
      return clean(base);
    }),
    workloads: d.workloads.map((w) =>
      clean({ workload_ref: w.workload_ref, role: w.role, rate: w.rate, deadline_ms: w.deadline_ms, rationale: w.rationale }),
    ),
  };
  if (d.copied_from) spec.copied_from = d.copied_from;
  return spec;
}

// ------------------------------------------------------------------------------------------------ page
export default function UcWizardPage({ params, query }) {
  const { scenario, isBase, needScenario, available } = useScenario();
  const from = query ? query.get("from") : null;
  const mode = params && params.uc ? "replace" : from ? "copy" : "create";
  const id = params && params.uc;
  const title = mode === "replace" ? "Edit use case" : mode === "copy" ? "Duplicate use case" : "New use case";
  const crumbs = [{ label: "Use cases", href: ucHref.list() }, ...(id ? [{ label: id, href: ucHref.page(id) }] : [])];
  if (!available) return html`<${PageHeader} title=${title} breadcrumb=${crumbs} /><${Loading} />`;
  if (isBase) {
    return html`<${PageHeader} title=${title} breadcrumb=${crumbs} />
      <${EmptyState}
        icon="flask-conical"
        title="Open a study first"
        description="Use cases are saved in a study's data."
        action=${html`<${Button} variant="primary" icon="folder-open" onClick=${() => needScenario(WRITE_REASON)}>Open a study</${Button}>
          <${Button} href=${id ? ucHref.page(id) : ucHref.list()} variant="ghost">Back</${Button}>`}
      />`;
  }
  return html`<${Wizard} key=${`${scenario}|${mode}|${id || from || ""}`} scenario=${scenario} mode=${mode} id=${id} from=${from} title=${title} crumbs=${crumbs} />`;
}

function Wizard({ scenario, mode, id, from, title, crumbs }) {
  const { info } = useApp();
  const { bump } = useScenario();
  const wide = useMediaQuery("(min-width: 1100px)");
  const schemaVersion = (info && info.airchitec && info.airchitec.schema_version) || undefined;
  const draftKey = `veloarch.ucdraft.${scenario}.${mode}.${id || from || "new"}`;
  const [vocab, setVocab] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [d, setD] = useState(null);
  const [staleDraft, setStaleDraft] = useState(false);
  const [derivedCopy, setDerivedCopy] = useState(false);
  const [notWizard, setNotWizard] = useState(false);
  const [step, setStep] = useState(0);
  const [res, setRes] = useState(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const dirty = useRef(false);
  const seq = useRef(0);

  // vocabulary, then the starting register (a saved draft, a fresh one, or the register of the use case)
  useEffect(() => {
    let alive = true;
    setLoadError(null);
    (async () => {
      try {
        const v = await air.get(withScenario("/api/vocab/ucs", scenario));
        if (!alive) return;
        setVocab(v);
        const saved = session.get(draftKey);
        if (saved) {
          setD(saved);
          dirty.current = true;
          if (mode !== "create") setStaleDraft(true);
          return;
        }
        if (mode === "create") {
          setD(freshDraft(v));
          return;
        }
        const src = mode === "copy" ? from : id;
        const r = await air.get(`/api/scenarios/${enc(scenario)}/ucs/${enc(src)}/register`, {
          query: mode === "copy" ? { new_id: v.next_id } : null,
        });
        if (!alive) return;
        if (mode === "replace" && r.derived) {
          setNotWizard(true);
          return;
        }
        setDerivedCopy(!!r.derived);
        setD(fromSpec(r.spec, v));
      } catch (err) {
        if (alive) setLoadError(err);
      }
    })();
    return () => {
      alive = false;
    };
  }, [scenario, mode, id, from, attempt]);

  const spec = useMemo(() => (d && vocab ? toSpec(d, schemaVersion) : null), [d, vocab, schemaVersion]);
  const specKey = spec ? JSON.stringify(spec) : "";

  // keep the draft
  useEffect(() => {
    if (d && dirty.current) session.set(draftKey, d);
  }, [d]);

  // live derivation, debounced
  useEffect(() => {
    if (!spec) return undefined;
    const mine = ++seq.current;
    setChecking(true);
    const timer = window.setTimeout(() => {
      air
        .post(`/api/scenarios/${enc(scenario)}/ucs/check`, { spec, mode })
        .then(
          (r) => mine === seq.current && setRes(r),
          (err) => mine === seq.current && setRes({ ok: false, errors: [errorMessage(err)], warnings: [] }),
        )
        .finally(() => mine === seq.current && setChecking(false));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [specKey, scenario]);

  if (notWizard) {
    return html`<${PageHeader} title=${title} breadcrumb=${crumbs} />
      <${EmptyState}
        icon="copy"
        title="Edited value by value"
        description="Duplicate it to describe a variant."
        action=${html`<${Button} variant="primary" icon="copy" href=${ucHref.copy(id)}>Duplicate it</${Button}>
          <${Button} href=${ucHref.page(id)} variant="ghost">Back</${Button}>`}
      />`;
  }
  if (loadError) {
    return html`<${PageHeader} title=${title} breadcrumb=${crumbs} />
      <${ErrorPanel} title="The wizard could not start" error=${loadError} onRetry=${() => setAttempt((a) => a + 1)} />`;
  }
  if (!vocab || !d) return html`<${PageHeader} title=${title} breadcrumb=${crumbs} /><${Loading} label="Preparing the wizard…" />`;

  const set = (patch) => {
    dirty.current = true;
    setD((prev) => ({ ...prev, ...patch }));
  };
  const hosts = vocab.hosts || { default: null, of_uc: {} };
  const hostOf = (uc) => (hosts.of_uc && hosts.of_uc[uc]) || hosts.default;
  const doneOf = {
    identity: !!(d.id && d.name && d.platform_ref),
    heatmap: d.heatmap.some((h) => h.position !== null || h.values),
    isa: (d.isa.base || []).length > 0,
    specs: d.specifications.length > 0,
    workloads: d.workloads.length > 0,
    review: false,
  };
  const canSave = !!(res && res.ok) && !checking;

  const discardDraft = () => {
    session.remove(draftKey);
    dirty.current = false;
    setStaleDraft(false);
    setD(null);
    setAttempt((a) => a + 1);
  };
  const leave = async () => {
    if (dirty.current) {
      const ok = await confirm({
        title: "Leave without saving?",
        message: "Your answers are not saved in the study data. The draft is discarded.",
        confirmLabel: "Discard and leave",
        danger: true,
      });
      if (!ok) return;
    }
    session.remove(draftKey);
    navigate(id && mode === "replace" ? ucHref.page(id) : ucHref.list());
  };
  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const r = await air.post(`/api/scenarios/${enc(scenario)}/ucs`, { spec, mode });
      session.remove(draftKey);
      dirty.current = false;
      bump();
      const savedId = (r && r.profile && r.profile.id) || d.id;
      toast.success(mode === "replace" ? "Use case saved." : `Use case “${d.name}” saved in the study data.`);
      navigate(ucHref.page(savedId));
    } catch (err) {
      setSaveError(err);
      setSaving(false);
    }
  };

  const current = STEPS[step].id;
  const panel = html`<${DerivedPanel} res=${res} checking=${checking} />`;
  return html`<${PageHeader}
      title=${mode === "replace" ? `Edit ${d.name || id}` : title}
      breadcrumb=${crumbs}
      description=${mode === "copy" ? "Change what differs; the original stays" : null}
    />
    ${staleDraft
      ? html`<${Callout}
          kind="info"
          title="Unsaved draft from an earlier visit"
          class="mb-16"
          actions=${html`<${Button} size="sm" onClick=${discardDraft}>Discard draft</${Button}>`}
        />`
      : null}
    ${derivedCopy && mode === "copy"
      ? html`<${Callout} kind="info" class="mb-16" title=${html`Answers derived from the original<${InfoTip} text="From its heat map, instruction set, the machine-readable parts of its requirements and its workloads. Requirement texts no rule had read stay qualitative." />`} />`
      : null}
    ${!wide
      ? html`<button type="button" class="wizard-status" onClick=${() => setPanelOpen(true)} aria-label="Show what the engine derives">
          <${StatusLine} res=${res} checking=${checking} />
          <span class="wizard-status-more">Derived profile <${Icon} name="chevron-right" size=${14} /></span>
        </button>`
      : null}
    <div class="wizard">
      <nav class="wizard-rail" aria-label="Wizard steps">
        <ol>
          ${STEPS.map(
            (s, i) => html`<li key=${s.id}>
              <button
                type="button"
                class=${cx("wizard-step", i === step && "is-current", doneOf[s.id] && "is-done")}
                aria-current=${i === step ? "step" : undefined}
                onClick=${() => setStep(i)}
              >
                <span class="step-dot">${doneOf[s.id] && i !== step ? html`<${Icon} name="check" size=${12} />` : i + 1}</span>
                <span class="wizard-step-label">${s.label}</span>
              </button>
            </li>`,
          )}
        </ol>
      </nav>
      <div class="wizard-main">
        <${Card} title=${html`${step + 1}. ${STEPS[step].label}<${InfoTip} text=${stepSubtitle(current)} />`}>
          ${current === "identity"
            ? html`<${IdentityStep} d=${d} set=${set} vocab=${vocab} mode=${mode} from=${from} hostOf=${hostOf} />`
            : current === "heatmap"
              ? html`<${HeatmapStep} d=${d} set=${set} vocab=${vocab} profile=${res && res.ok ? res.profile : null} />`
              : current === "isa"
                ? html`<${IsaStep} d=${d} set=${set} vocab=${vocab} />`
                : current === "specs"
                  ? html`<${SpecsStep} d=${d} set=${set} vocab=${vocab} />`
                  : current === "workloads"
                    ? html`<${WorkloadsStep} d=${d} set=${set} vocab=${vocab} />`
                    : html`<${ReviewStep} d=${d} vocab=${vocab} res=${res} checking=${checking} mode=${mode} from=${from} hostOf=${hostOf} />`}
        </${Card}>
        ${saveError ? html`<${Callout} kind="error" title="The use case was not saved" class="mt-16">${errorMessage(saveError)}</${Callout}>` : null}
        <div class="wizard-foot">
          <${Button} variant="ghost" onClick=${leave}>Cancel</${Button}>
          <span class="spacer"></span>
          ${step > 0 ? html`<${Button} icon="arrow-left" onClick=${() => setStep(step - 1)}>Back</${Button}>` : null}
          ${step < STEPS.length - 1
            ? html`<${Button} variant=${step === STEPS.length - 2 ? "primary" : "secondary"} iconRight="arrow-right" onClick=${() => setStep(step + 1)}>Next</${Button}>`
            : null}
          ${step === STEPS.length - 1
            ? html`<${Button} variant="primary" icon="check" loading=${saving} disabled=${!canSave} title=${canSave ? undefined : "Fix what the derived profile shows first"} onClick=${save}>
                ${mode === "replace" ? "Save changes" : "Save use case"}
              </${Button}>`
            : null}
        </div>
      </div>
      ${wide ? html`<aside class="wizard-panel" aria-label="What the exploration engine derives" aria-live="polite">${panel}</aside>` : null}
    </div>
    ${!wide
      ? html`<${Drawer} open=${panelOpen} title="What the engine derives" onClose=${() => setPanelOpen(false)} width=${420}>${panel}</${Drawer}>`
      : null}`;
}

function stepSubtitle(id) {
  return {
    identity: "Name, owner and the platform the designs are placed on.",
    heatmap: "Where the use case sits on each criterion, and how much each criterion counts.",
    isa: "The base instruction set and the extensions the cores must have (hard filters) or should have (preferences). Use the names of the source documents.",
    specs: "Further requirements, entered as structured choices (never read from free text), each becoming a requirement of the profile.",
    workloads: "What the use case runs. A rate given here replaces the workload's own; a neural network needs a rate in one of the two places. Workloads made of work items keep their items' rates.",
    review: "Check the summary, then save the use case in the study data.",
  }[id];
}

// ------------------------------------------------------------------------------------------------ derived panel
function StatusLine({ res, checking }) {
  if (checking && !res) return html`<span class="status status-muted"><${Spinner} size=${14} />Checking…</span>`;
  if (!res) return html`<span class="status status-muted"><${Icon} name="circle-dashed" size=${14} />Not checked yet</span>`;
  const warnings = (res.warnings || []).length;
  return html`<span class="row gap-8">
    ${res.ok
      ? html`<span class="status"><${Icon} name="circle-check" size=${14} />Valid${warnings ? html` · ${plural(warnings, "warning")}` : null}</span>`
      : html`<span class="status status-error"><${Icon} name="circle-x" size=${14} />Not valid yet · ${plural(problemList(res.errors).length, "problem")}</span>`}
    ${checking ? html`<${Spinner} size=${12} />` : null}
  </span>`;
}

const unitless = (key) => words(String(key).replace(/_(mm2|mw|w|ms|s)$/i, ""));

function budgetRow(key, value) {
  const label = unitless(key);
  if (!isNum(value)) return [label, "Not set"];
  if (/_mm2$/.test(key)) return [label, `${fmtNum(value, 4)} mm²`];
  if (/_mw$/.test(key)) return [label, `${fmtNum(value, 4)} mW`];
  if (/load$/.test(key)) return [label, fmtPct(value, 0)];
  return [label, fmtNum(value, 4)];
}

function filterText(f) {
  const v = Array.isArray(f.value) ? f.value.join(", ") : String(f.value);
  return `${f.subject} ${f.op} ${v}`;
}

/** The engine's validation messages, one problem per line, without the field paths of the register. */
function problemList(errors) {
  const out = [];
  for (const e of errors || []) {
    for (const piece of String(e).split(/;\s*(?=[A-Za-z_]+(?:\.\d+)*(?:\.[A-Za-z_]+)*:\s)/)) {
      let t = piece.trim().replace(/^[A-Za-z_]+(?:\.\d+)*(?:\.[A-Za-z_]+)*:\s*(?:Value error,\s*)?/, (m) => {
        const field = m.split(":")[0];
        return /\d/.test(field) || /Value error/.test(m) ? "" : `${words(field.split(".").pop())}: `;
      });
      t = t.replace(/String should have at least 1 character/i, "enter a value").replace(/Field required/i, "missing");
      t = plainOr(t);
      if (t) out.push(t.charAt(0).toUpperCase() + t.slice(1));
    }
  }
  return out;
}

function DerivedPanel({ res, checking }) {
  const p = res && res.ok ? res.profile : null;
  const filters = p ? (p.requirements || []).flatMap((r) => r.filters || []) : [];
  const weights = res && res.objective_weights ? Object.entries(res.objective_weights).map(([k, v]) => ({ key: k, label: unitless(k), importance: v })) : [];
  return html`<div class="derived">
    <div class="derived-head">
      <div class="derived-title">What the engine derives</div>
      <${StatusLine} res=${res} checking=${checking} />
    </div>
    ${!res
      ? html`<p class="small muted">Fill in the steps: the profile is derived as you type.</p>`
      : !res.ok
        ? html`<ul class="derived-errors">${problemList(res.errors).map((e, i) => html`<li key=${i}><${Icon} name="circle-x" size=${13} /><span>${e}</span></li>`)}</ul>`
        : html`
            ${(res.warnings || []).length
              ? html`<ul class="derived-warnings">${res.warnings.map((w, i) => html`<li key=${i}><${Icon} name="triangle-alert" size=${13} /><span>${plain(String(w).replace(/^warning:\s*/i, ""))}</span></li>`)}</ul>`
              : null}
            <div class="derived-block">
              <div class="derived-label">Budgets</div>
              <${KeyValue} dense items=${Object.entries(res.budgets || {}).map(([k, v]) => budgetRow(k, v))} />
            </div>
            <div class="derived-block">
              <div class="derived-label">Classes and constraints</div>
              ${(p.constraints || []).length
                ? html`<${KeyValue} dense items=${p.constraints.map((c) => [words(c.name), valueWords(c.value && c.value.value)])} />`
                : html`<p class="small muted">None</p>`}
            </div>
            <div class="derived-block">
              <div class="derived-label">Function needs</div>
              ${(p.function_needs || []).length
                ? html`<ul class="derived-list">${p.function_needs.map(
                    (n, i) => html`<li key=${i}><span>${words(n.function)}</span><span class="muted">${n.kind}${Object.entries(n.targets || {})
                      .map(([k, t]) => ` · ${words(k).toLowerCase()} ${valueWords(t && t.value !== undefined ? t.value : t)}${t && t.unit && t.unit !== "1" ? ` ${t.unit}` : ""}`)
                      .join("")}</span></li>`,
                  )}</ul>`
                : html`<p class="small muted">None</p>`}
            </div>
            <div class="derived-block">
              <div class="derived-label">Hard filters</div>
              ${filters.length
                ? html`<ul class="derived-list">${filters.map((f, i) => html`<li key=${i}><code class="code-chip">${filterText(f)}</code></li>`)}</ul>`
                : html`<p class="small muted">None</p>`}
            </div>
            ${weights.length
              ? html`<div class="derived-block">
                  <div class="derived-label">Objective weights</div>
                  <${CritBars} items=${weights.sort((a, b) => b.importance - a.importance)} max=${1} />
                </div>`
              : null}
          `}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 1: identity
function hostText(h) {
  if (!h) return DASH;
  const f = h.frequency && isNum(h.frequency.value) ? ` (${fmtNum(h.frequency.value, 4)} ${h.frequency.unit || ""})` : "";
  return `${h.name || h.id}${f}`;
}

function IdentityStep({ d, set, vocab, mode, from, hostOf }) {
  const mine = hostOf(d.id);
  const source = mode === "copy" ? hostOf(from) : null;
  const platforms = vocab.platforms || [];
  return html`<div class="stack gap-16">
    <div class="form-grid wizard-grid-2">
      <${Field} label="Name" required>
        <${Input} value=${d.name} onChange=${(v) => set({ name: v })} maxlength="120" autocomplete="off" />
      </${Field}>
      <${Field} label="Id" required hint=${mode === "replace" ? "The id of a saved use case cannot change." : `Free ids start at ${vocab.next_id}.`}>
        <${Input} value=${d.id} onChange=${(v) => set({ id: v.trim() })} disabled=${mode === "replace"} mono autocomplete="off" />
      </${Field}>
      <${Field} label="Owner">
        <${Input} value=${d.owner} onChange=${(v) => set({ owner: v })} autocomplete="off" />
      </${Field}>
      <${Field} label="Status">
        <${Select} value=${d.status} onChange=${(v) => set({ status: v })} options=${(vocab.statuses || []).map((s) => ({ value: s, label: words(s) }))} />
      </${Field}>
    </div>
    <${Field} label="Platform" required>
      <${Select} value=${d.platform_ref} onChange=${(v) => set({ platform_ref: v })} options=${platforms.map((p) => ({ value: p.id, label: p.name || p.id }))} />
    </${Field}>
    <${KeyValue} items=${[["Host core", hostText(mine)]]} />
    ${source && mine && source.id !== mine.id
      ? html`<${Callout} kind="warning" title="The copy runs on another host core">
          The original runs on ${hostText(source)}; the copy gets ${hostText(mine)}, the default host of new use cases. Its results can differ from the original's.
        </${Callout}>`
      : null}
    ${(vocab.unusable_platforms || []).length
      ? html`<p class="small muted">Not offered because the exploration cannot use them: ${vocab.unusable_platforms.map((p) => p.id).join(", ")}.</p>`
      : null}
    <${Field} label="Description">
      <${Textarea} value=${d.description} onChange=${(v) => set({ description: v })} rows=${3} />
    </${Field}>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 2: heat map
function HeatRow({ dim, h, derived, onChange }) {
  const expert = !!h.values;
  const pos = expert ? null : h.position;
  const dpos = derived && derived.position && derived.position.value;
  const imp = derived && derived.importance && derived.importance.value;
  const setPos = (v) => onChange({ ...h, position: Math.round(Number(v) * 10) / 10, values: null });
  const toggleExpert = async () => {
    if (expert) {
      if ((h.values || []).some((v) => v !== null) && !(await confirm({ title: `Back to the slider for ${dim.label}?`, message: "The memberships you typed are discarded.", confirmLabel: "Use the slider" }))) return;
      onChange({ ...h, values: null, position: null });
    } else {
      const row = h.position !== null && derived && derived.distribution ? derived.distribution.values : null;
      onChange({ ...h, values: row ? [...row] : Array(11).fill(null), position: null });
    }
  };
  return html`<div class=${cx("heat-row", pos === null && !expert && "is-unset")}>
    <div class="heat-row-label">
      <span class="strong">${dim.label}</span>
      <span class="small muted">${dim.min_label || "0"} → ${dim.max_label || "1"}</span>
    </div>
    <div class="heat-row-control">
      ${expert
        ? html`<div class="heat-cells" role="group" aria-label=${`${dim.label}: membership per level`}>
            ${Array.from({ length: 11 }, (_, i) => html`<label key=${i} class="heat-cell-input">
              <span class="small muted">${(i / 10).toFixed(1)}</span>
              <input
                type="number"
                class="input input-num"
                min="0"
                max="1"
                step="0.25"
                value=${h.values && h.values[i] !== null && h.values[i] !== undefined ? h.values[i] : ""}
                aria-label=${`${dim.label}, membership at ${(i / 10).toFixed(1)}`}
                onInput=${(e) => {
                  const vals = [...(h.values || Array(11).fill(null))];
                  vals[i] = e.currentTarget.value === "" ? null : Number(e.currentTarget.value);
                  onChange({ ...h, values: vals, position: null });
                }}
              />
            </label>`)}
          </div>`
        : html`<div class="heat-slider">
            <input
              type="range"
              class="range"
              min="0"
              max="1"
              step="0.1"
              value=${pos === null ? 0.5 : pos}
              aria-label=${`${dim.label}: required level`}
              aria-valuetext=${pos === null ? "not set" : String(pos)}
              onInput=${(e) => setPos(e.currentTarget.value)}
              onClick=${(e) => pos === null && setPos(e.currentTarget.value)}
            />
            <span class="heat-slider-value num">${pos === null ? "Not set" : pos.toFixed(1)}</span>
          </div>`}
      ${isNum(dpos) && expert ? html`<span class="small muted">Derived level ${fmtNum(dpos, 2)}</span>` : null}
    </div>
    <div class="heat-row-weight">
      <${NumberInput}
        value=${h.weighting}
        onChange=${(v) => onChange({ ...h, weighting: v })}
        min=${1}
        max=${99}
        step=${1}
        integer
        placeholder="1"
        aria-label=${`${dim.label}: weighting`}
      />
      <span class="small muted num heat-imp" data-tip="Importance: this weighting as a share of all weightings">${isNum(imp) ? fmtPct(imp, 1) : DASH}</span>
    </div>
    <div class="heat-row-actions">
      <${Menu}
        label=${`More for ${dim.label}`}
        items=${[
          { label: expert ? "Use the slider" : "Type 11 memberships", icon: icon(expert ? "sliders-horizontal" : "grid-3x3"), onClick: toggleExpert },
          { label: "Clear", icon: icon("eraser"), disabled: pos === null && !expert, onClick: () => onChange({ ...h, position: null, values: null }) },
        ]}
      />
    </div>
  </div>`;
}

function HeatmapStep({ d, set, vocab, profile }) {
  const derived = Object.fromEntries(((profile && profile.heatmap) || []).map((x) => [x.key, x]));
  const positioned = d.heatmap.filter((h) => h.position !== null || h.values).length;
  return html`<div class="stack gap-12">
    <div class="row row-wrap gap-8 small muted"><span>${positioned} of ${d.heatmap.length} criteria placed</span><${InfoTip} text="Place the use case between the two ends of each axis (0 to 1); a slider spreads the level a little around the step, “Type 11 memberships” sets each level yourself. The weighting says how much a criterion counts (1 = least); importance is its share of all weightings. Unset criteria are not used." /></div>
    <div class="heat-rows" role="list">
      <div class="heat-row is-head" aria-hidden="true">
        <span>Criterion</span><span>Required level</span><span>Weighting · importance</span><span></span>
      </div>
      ${(vocab.dimensions || []).map((dim) => {
        const i = d.heatmap.findIndex((h) => h.key === dim.key);
        if (i < 0) return null;
        return html`<div role="listitem" key=${dim.key}>
          <${HeatRow}
            dim=${dim}
            h=${d.heatmap[i]}
            derived=${derived[dim.key]}
            onChange=${(h) => set({ heatmap: d.heatmap.map((x, k) => (k === i ? h : x)) })}
          />
        </div>`;
      })}
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 3: ISA
function ListInput({ label, items, onChange, suggestions, placeholder, hint }) {
  const [text, setText] = useState("");
  const listId = `dl-${label.replace(/\W+/g, "-").toLowerCase()}`;
  const add = () => {
    const v = text.trim();
    if (v && !items.includes(v)) onChange([...items, v]);
    setText("");
  };
  return html`<${Field} label=${label} hint=${hint}>
    <div class="stack gap-8">
      <div class="chip-list">
        ${items.length
          ? items.map(
              (x) => html`<span key=${x} class="chip">
                <span class="mono">${x}</span>
                <button type="button" class="chip-remove" aria-label=${`Remove ${x} from ${label.toLowerCase()}`} onClick=${() => onChange(items.filter((y) => y !== x))}>
                  <${Icon} name="x" size=${12} />
                </button>
              </span>`,
            )
          : html`<span class="small muted">None yet</span>`}
      </div>
      <div class="row gap-8 chip-add">
        <${Input} value=${text} onChange=${setText} list=${listId} placeholder=${placeholder} onEnter=${add} mono aria-label=${`Add to ${label.toLowerCase()}`} />
        <datalist id=${listId}>${(suggestions || []).map((s) => html`<option key=${s} value=${s} />`)}</datalist>
        <${Button} icon="plus" onClick=${add} disabled=${!text.trim()}>Add</${Button}>
      </div>
    </div>
  </${Field}>`;
}

function IsaStep({ d, set, vocab }) {
  const isa = d.isa;
  const setI = (p) => set({ isa: { ...isa, ...p } });
  return html`<div class="stack gap-20">
    <${Field} label="Base instruction set">
      <div class="row row-wrap gap-16">
        ${(vocab.base_isas || []).map(
          (b) => html`<${Checkbox}
            key=${b}
            label=${b}
            checked=${isa.base.includes(b)}
            onChange=${(on) => setI({ base: on ? [...isa.base, b] : isa.base.filter((x) => x !== b) })}
          />`,
        )}
      </div>
    </${Field}>
    <${ListInput} label="Required extensions" items=${isa.required} suggestions=${vocab.isa_names} placeholder="Extension name" onChange=${(v) => setI({ required: v })} hint="Designs whose core lacks one of these are left out." />
    <${ListInput} label="Preferred extensions" items=${isa.preferred} suggestions=${vocab.isa_names} placeholder="Extension name" onChange=${(v) => setI({ preferred: v })} hint="Recorded as preferences." />
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 4: specifications
function nextSpecId(list) {
  let n = list.length + 1;
  const used = new Set(list.map((s) => s.spec_id));
  while (used.has(`S${String(n).padStart(2, "0")}`)) n += 1;
  return `S${String(n).padStart(2, "0")}`;
}

function newSpec(kind, list, vocab) {
  const s = { ...ROW_DEFAULTS, spec_id: nextSpecId(list), kind };
  return withKindDefaults(s, vocab);
}

function withKindDefaults(s, vocab) {
  const out = { ...s };
  if (s.kind === "filter" || s.kind === "preference") {
    const subjects = s.kind === "filter" ? vocab.filter_subjects : vocab.preference_subjects;
    const ops = s.kind === "filter" ? vocab.filter_ops : vocab.preference_ops;
    if (!out.subject || !(subjects || []).includes(out.subject)) out.subject = (subjects || [])[0] || "";
    if (!out.op || !(ops || []).includes(out.op)) out.op = (ops || [])[0] || "";
  }
  if (s.kind === "constraint") {
    if (!out.constraint_name) out.constraint_name = (vocab.constraint_names || [])[0] || "";
    const values = (vocab.constraint_values || {})[out.constraint_name] || [];
    if (!present(out.constraint_value) || !values.includes(out.constraint_value)) out.constraint_value = values[0] ?? "";
  }
  if (s.kind === "need") {
    if (!out.tunit) out.tunit = ((vocab.target_units || {}).throughput || [])[0] || "";
  }
  return out;
}

function SpecRow({ s, i, vocab, onChange, onRemove }) {
  const kind = SPEC_KINDS.find((k) => k.value === s.kind) || SPEC_KINDS[SPEC_KINDS.length - 1];
  const subjects = s.kind === "filter" ? vocab.filter_subjects : vocab.preference_subjects;
  const ops = s.kind === "filter" ? vocab.filter_ops : vocab.preference_ops;
  const values = (vocab.subject_values || {})[s.subject];
  const units = (vocab.target_units || {}).throughput || [];
  const target = s.targets && s.targets.throughput;
  const constraintValues = (vocab.constraint_values || {})[s.constraint_name] || [];
  return html`<div class="spec-row">
    <div class="spec-row-head">
      <${Badge} mono variant="outline">${s.spec_id}</${Badge}>
      <${Select}
        size="sm"
        value=${s.kind}
        aria-label=${`Kind of ${s.spec_id}`}
        onChange=${(v) => onChange(withKindDefaults({ ...ROW_DEFAULTS, spec_id: s.spec_id, title: s.title, text: s.text, kind: v }, vocab))}
        options=${SPEC_KINDS.map((k) => ({ value: k.value, label: k.label }))}
      />
      <span class="spacer"></span>
      <${IconButton} icon="trash-2" label=${`Remove ${s.spec_id}`} onClick=${onRemove} />
    </div>
    <p class="small muted">${kind.text}</p>
    <div class="form-grid wizard-grid-2">
      <${Field} label="Title" required>
        <${Input} value=${s.title} onChange=${(v) => onChange({ ...s, title: v })} autocomplete="off" />
      </${Field}>
      ${s.kind === "filter" || s.kind === "preference"
        ? html`<${Field} label="Subject">
              <${Select} value=${s.subject} onChange=${(v) => onChange({ ...s, subject: v, value: "" })} options=${(subjects || []).map((x) => ({ value: x, label: x }))} />
            </${Field}>
            <${Field} label="Operator">
              <${Select} value=${s.op} onChange=${(v) => onChange({ ...s, op: v })} options=${(ops || []).map((x) => ({ value: x, label: words(x).toLowerCase() }))} />
            </${Field}>
            <${Field} label="Value">
              ${values
                ? html`<${Select} value=${s.value} placeholder="Choose a value" onChange=${(v) => onChange({ ...s, value: v })} options=${values.map((x) => ({ value: x, label: String(x) }))} />`
                : html`<${Input} value=${s.value} onChange=${(v) => onChange({ ...s, value: v })} list="uc-isa-names" mono autocomplete="off" />
                    <datalist id="uc-isa-names">${(vocab.isa_names || []).map((x) => html`<option key=${x} value=${x} />`)}</datalist>`}
            </${Field}>`
        : null}
      ${s.kind === "need"
        ? html`<${Field} label="Function">
              <${Select}
                value=${s.function}
                placeholder="Choose a function"
                onChange=${(v) => onChange({ ...s, function: v })}
                options=${(vocab.functions || []).map((f) => ({ value: f.id, label: `${words(f.id)} · ${plain(f.description || "")}` }))}
              />
            </${Field}>
            <${Field} label="Need">
              <${Select} value=${s.need_kind} onChange=${(v) => onChange({ ...s, need_kind: v })} options=${[{ value: "required", label: "Required" }, { value: "preference", label: "Preferred" }]} />
            </${Field}>
            <${Field} label="Throughput target" hint="Leave empty for no target.">
              <div class="row gap-8">
                <${NumberInput}
                  value=${target ? target.value : null}
                  min=${0}
                  onChange=${(v) => onChange({ ...s, targets: v === null ? {} : { throughput: { value: v, unit: s.tunit || units[0] } } })}
                />
                <${Select}
                  value=${s.tunit || units[0]}
                  aria-label="Unit of the throughput target"
                  onChange=${(u) => onChange({ ...s, tunit: u, targets: target ? { throughput: { ...target, unit: u } } : {} })}
                  options=${units.map((u) => ({ value: u, label: u }))}
                />
              </div>
            </${Field}>`
        : null}
      ${s.kind === "constraint"
        ? html`<${Field} label="Constraint">
              <${Select}
                value=${s.constraint_name}
                onChange=${(v) => onChange({ ...s, constraint_name: v, constraint_value: ((vocab.constraint_values || {})[v] || [])[0] ?? "" })}
                options=${(vocab.constraint_names || []).map((x) => ({ value: x, label: words(x) }))}
              />
            </${Field}>
            <${Field} label="Value">
              <${Select}
                value=${String(s.constraint_value)}
                onChange=${(v) => onChange({ ...s, constraint_value: constraintValues.find((x) => String(x) === v) ?? v })}
                options=${constraintValues.map((x) => ({ value: String(x), label: valueWords(x) }))}
              />
            </${Field}>`
        : null}
    </div>
    <${Field} label="Text" hint="Kept as written.">
      <${Input} value=${s.text} onChange=${(v) => onChange({ ...s, text: v })} autocomplete="off" />
    </${Field}>
  </div>`;
}

function SpecsStep({ d, set, vocab }) {
  const setRow = (i, next) => set({ specifications: d.specifications.map((x, k) => (k === i ? next : x)) });
  const add = (kind) => set({ specifications: [...d.specifications, newSpec(kind, d.specifications, vocab)] });
  return html`<div class="stack gap-16">
    ${d.specifications.length
      ? d.specifications.map(
          (s, i) => html`<${SpecRow}
            key=${s.spec_id}
            s=${s}
            i=${i}
            vocab=${vocab}
            onChange=${(next) => setRow(i, next)}
            onRemove=${() => set({ specifications: d.specifications.filter((_, k) => k !== i) })}
          />`,
        )
      : html`<${EmptyState} compact icon="list-plus" title="No specifications yet" />`}
    <div class="row row-wrap gap-8">
      ${SPEC_KINDS.map((k) => html`<${Button} key=${k.value} size="sm" icon="plus" onClick=${() => add(k.value)}>${k.label}</${Button}>`)}
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 5: workloads
function WorkloadsStep({ d, set, vocab }) {
  const all = vocab.workloads || [];
  const free = all.filter((w) => !d.workloads.some((x) => x.workload_ref === w.id));
  const [pick, setPick] = useState("");
  const chosen = free.some((w) => w.id === pick) ? pick : (free[0] && free[0].id) || "";
  const setW = (i, p) => set({ workloads: d.workloads.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  return html`<div class="stack gap-16">
    ${d.workloads.length
      ? html`<div class="wl-rows">
          ${d.workloads.map((w, i) => {
            const info = all.find((x) => x.id === w.workload_ref);
            const dnn = info && info.layers > 0;
            return html`<div key=${w.workload_ref} class="wl-row">
              <div class="wl-row-head">
                <div class="stack gap-0 grow">
                  <span class="strong">${info ? info.name || w.workload_ref : w.workload_ref}</span>
                  <span class="small muted">${info ? `${dnn ? `Neural network · ${plural(info.layers, "layer")}` : "Work items"}${isNum(info.rate) ? ` · own rate ${fmtNum(info.rate, 4)} /s` : ""}` : "Not in the data"}</span>
                </div>
                <${IconButton} icon="trash-2" label=${`Remove ${w.workload_ref}`} onClick=${() => set({ workloads: d.workloads.filter((x) => x !== w) })} />
              </div>
              <div class="wl-row-fields">
                <${Field} label="Role">
                  <${Select} value=${w.role} onChange=${(v) => setW(i, { role: v })} options=${[{ value: "primary", label: "Primary" }, { value: "optional", label: "Optional" }]} />
                </${Field}>
                <${Field} label="Rate" hint=${dnn ? (isNum(info.rate) ? "Empty: the workload's own rate." : "Required for a neural network.") : "Leave empty."}>
                  <${NumberInput} value=${w.rate ?? null} min=${0} unit="/s" onChange=${(v) => setW(i, { rate: v })} />
                </${Field}>
                <${Field} label="Deadline" hint="Optional.">
                  <${NumberInput} value=${w.deadline_ms ?? null} min=${0} unit="ms" onChange=${(v) => setW(i, { deadline_ms: v })} />
                </${Field}>
                <${Field} label="Why it runs here" class="wl-row-why">
                  <${Input} value=${w.rationale || ""} onChange=${(v) => setW(i, { rationale: v })} />
                </${Field}>
              </div>
            </div>`;
          })}
        </div>`
      : html`<${EmptyState} compact icon="layers" title="No workload assigned yet" />`}
    ${free.length
      ? html`<div class="row row-wrap gap-8 wl-add">
          <${Select} value=${chosen} onChange=${setPick} aria-label="Workload to assign" options=${free.map((w) => ({ value: w.id, label: `${w.name || w.id}${w.layers > 0 ? " · neural network" : ""}` }))} />
          <${Button}
            icon="plus"
            onClick=${() => set({ workloads: [...d.workloads, { workload_ref: chosen, role: "primary", rate: null, deadline_ms: null, rationale: "" }] })}
          >Assign</${Button}>
        </div>`
      : html`<p class="small muted">Every workload is assigned.</p>`}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ step 6: review
function ReviewStep({ d, vocab, res, checking, mode, from, hostOf }) {
  const platform = (vocab.platforms || []).find((p) => p.id === d.platform_ref);
  const placed = d.heatmap.filter((h) => h.position !== null || h.values).length;
  const mine = hostOf(d.id);
  const source = mode === "copy" ? hostOf(from) : null;
  return html`<div class="stack gap-16">
    ${checking && !res
      ? html`<${Callout} kind="info" title="Checking your answers…" />`
      : res && res.ok
        ? html`<${Callout} kind="success" title="Ready to save" />`
        : html`<${Callout} kind="error" title="Not ready: fix what the derived profile lists" />`}
    <${KeyValue}
      items=${[
        ["Name", d.name || DASH],
        ["Id", html`<span class="mono">${d.id || DASH}</span>`],
        ["Owner", d.owner || DASH],
        ["Status", words(d.status || "")],
        ["Platform", platform ? platform.name || platform.id : d.platform_ref || DASH],
        ["Host core", html`${hostText(mine)}${source && mine && source.id !== mine.id ? html` <span class="muted">(the original: ${hostText(source)})</span>` : null}`],
        ["Heat map", `${placed} of ${d.heatmap.length} criteria placed`],
        [
          "Instruction set",
          `Base ${(d.isa.base || []).join(", ") || "none"}; ${plural((d.isa.required || []).length, "required extension")}, ${plural((d.isa.preferred || []).length, "preferred extension")}`,
        ],
        ["Specifications", plural(d.specifications.length, "specification")],
        ["Workloads", d.workloads.map((w) => w.workload_ref).join(", ") || "None"],
        ["Saved as", mode === "replace" ? "A change of this use case in the study data" : mode === "copy" ? "A copy in the study data" : "A new use case in the study data"],
      ]}
    />
  </div>`;
}

