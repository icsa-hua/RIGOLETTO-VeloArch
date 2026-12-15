/**
 * Shared parts of the data wizards (workload wizard, IP-card wizard). The wizards only collect inputs: the
 * exploration engine validates every draft, stamps its sources and says what it will do with it.
 *
 * Exports
 *   USER_SOURCES, SOURCE_HELP     the sources a person may give (assumption, estimate, document, partner)
 *   userRef(ref)                  the person's own part of a reference (the engine's stamps removed)
 *   S0()                          {source: "assumption", ref: ""}
 *   useDraft(key, make)           → [draft, setDraft(patch | fn), clearDraft(), restored]: kept in sessionStorage
 *   useLiveCheck(run, key, delay) → {res, busy}: debounced; a stale answer never replaces a newer one
 *   SourceControl{value, onChange, sources, label}
 *   QField{label, hint, q, units, onChange, required, sources, integer, min, placeholder}   a sourced quantity
 *   FactField{label, hint, f, options, onChange, required, sources, placeholder}        a sourced fact (one value)
 *   ListFactField{label, hint, f, options, onChange, required, sources, labels}         a sourced list of options
 *   ListInput{value, onChange, numeric, placeholder}   comma-separated list → array
 *   WizardSteps{steps: [{id, label, done}], current, onStep}
 *   WizardLayout{steps, step, onStep, title, intro, panel, footer, status, children}
 *   WzSection{title, description, actions, children}
 *   WzItem{index, title, summary, open, onToggle, actions, children}
 *   LiveCheck{res, busy, title, idle, children}   the engine's verdict on the draft
 *   tipLabel(label, hint)         a field label with the hint as an InfoTip (spec §10: hints are not paragraphs)
 *   Advanced{open, children}      the closed "Advanced" section of a wizard step
 */
import { html, useEffect, useRef, useState } from "../../lib/preact.js";
import { ProvBadge } from "../../lib/airchitec.js";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  Details,
  Field,
  Icon,
  IconButton,
  InfoTip,
  Input,
  NumberInput,
  Select,
  Spacer,
  Spinner,
  cx,
  icon,
  useUid,
} from "../../lib/components.js";
import { engineText, sourceWord, storageSession } from "./data_common.js";

export const USER_SOURCES = ["assumption", "estimate", "document", "partner"];
export const SOURCE_HELP = {
  assumption: "Your hypothesis. The engine records the study and the date with it.",
  estimate: "An engineering estimate: say what it rests on.",
  document: "A project document: name it and the section, table or row.",
  partner: "Stated by the IP owner: name the organisation and the date.",
};
const REF_PLACEHOLDER = {
  assumption: "Note (optional)",
  estimate: "What the estimate rests on",
  document: "Document and section, table or row",
  partner: "Organisation and date",
};

const STAMP_ASSUMPTION = /\s*(?:—\s*)?scenario [A-Za-z0-9_-]+: [^]*?; ASSUMPTIONS A-057\s*$/;
const STAMP_ENTERED = /\s*\(entered in scenario [A-Za-z0-9_-]+ \d{4}-\d{2}-\d{2}(?:; was [^)]*)?\)\s*$/;

export function userRef(ref) {
  return String(ref || "").replace(STAMP_ASSUMPTION, "").replace(STAMP_ENTERED, "").trim();
}

export const S0 = () => ({ source: "assumption", ref: "" });

/** A field label with its hint as an InfoTip instead of a line of text under the field. */
export function tipLabel(label, hint) {
  return hint ? html`${label}<${InfoTip} text=${hint} />` : label;
}

/** The optional fields of a step: closed by default (open it when a field inside has an error). */
export function Advanced({ open, summary = "Advanced", children }) {
  return html`<${Details} summary=${summary} open=${!!open} class="wz-adv"><div class="wz-adv-body">${children}</div></${Details}>`;
}

// ------------------------------------------------------------------------------------------------ drafts
export function useDraft(key, make) {
  const [state, setState] = useState(() => {
    const saved = key ? storageSession.get(key) : null;
    return saved ? { draft: saved, restored: true } : { draft: typeof make === "function" ? make() : make, restored: false };
  });
  const lastKey = useRef(key);
  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    const saved = key ? storageSession.get(key) : null;
    setState(saved ? { draft: saved, restored: true } : { draft: typeof make === "function" ? make() : make, restored: false });
  }, [key]);
  const setDraft = (upd) =>
    setState((s) => {
      const next = typeof upd === "function" ? upd(s.draft) : { ...s.draft, ...upd };
      if (key && next) storageSession.set(key, next);
      return { ...s, draft: next };
    });
  const replaceDraft = (next, { keep = false } = {}) => {
    if (key && keep && next) storageSession.set(key, next);
    setState({ draft: next, restored: false });
  };
  const clear = () => {
    if (key) storageSession.remove(key);
  };
  return [state.draft, setDraft, clear, state.restored, replaceDraft];
}

// ------------------------------------------------------------------------------------------------ live check
export function useLiveCheck(run, key, delay = 500) {
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!key) return undefined;
    const mine = ++seq.current;
    setBusy(true);
    const timer = setTimeout(() => {
      Promise.resolve(runRef.current())
        .then(
          (r) => mine === seq.current && setRes(r),
          (err) => mine === seq.current && setRes({ ok: false, errors: [err && err.message ? err.message : String(err)], warnings: [], failed: true }),
        )
        .finally(() => mine === seq.current && setBusy(false));
    }, delay);
    return () => clearTimeout(timer);
  }, [key]);
  return { res, busy };
}

// ------------------------------------------------------------------------------------------------ sourced fields
const sourceOptions = (sources) => (sources || USER_SOURCES).map((s) => ({ value: s, label: sourceWord[s] || s }));

export function SourceControl({ value, onChange, sources, label = "Source" }) {
  const v = value || S0();
  const shown = userRef(v.ref);
  const needsRef = v.source && v.source !== "assumption";
  const missing = needsRef && !shown.trim();
  // the reference is shown as one quiet line; the input opens on demand (or when a reference is missing)
  const [noteOpen, setNoteOpen] = useState(false);
  const showRef = noteOpen || missing;
  const options = sourceOptions(sources);
  if (v.source && !options.some((o) => o.value === v.source)) options.push({ value: v.source, label: sourceWord[v.source] || v.source, disabled: true });
  return html`<div class="wz-src">
    <div class="wz-src-row">
      <${ProvBadge} source=${v.source || "assumption"} reference=${shown || SOURCE_HELP[v.source] || ""} />
      <${Select}
        size="sm"
        class="wz-src-select"
        value=${v.source || "assumption"}
        options=${options}
        aria-label=${label}
        onChange=${(s) => onChange({ ...v, source: s })}
      />
      ${!showRef
        ? shown
          ? html`<button type="button" class="link-btn wz-note-btn wz-ref-text" data-tip=${engineText(shown)} onClick=${() => setNoteOpen(true)}>${engineText(shown)}</button>`
          : html`<button type="button" class="link-btn wz-note-btn" onClick=${() => setNoteOpen(true)}>${needsRef ? "Add reference" : "Add note"}</button>`
        : null}
    </div>
    ${showRef
      ? html`<${Input}
          class="wz-src-ref"
          value=${shown}
          placeholder=${REF_PLACEHOLDER[v.source] || "Reference"}
          invalid=${missing}
          aria-label=${needsRef ? `${label}: reference (required)` : `${label}: note`}
          onChange=${(t) => onChange({ ...v, ref: t })}
        />`
      : null}
    ${missing ? html`<p class="field-error"><${Icon} name="circle-alert" size=${13} /><span>${SOURCE_HELP[v.source]}</span></p>` : null}
  </div>`;
}

export function QField({ label, hint, q, units = [""], onChange, required, sources, integer, min, placeholder, disabled, class: cls }) {
  const unit = (q && q.unit) || units[0] || "";
  const set = (value) => {
    if (value === null) onChange(null);
    else onChange({ ...(q || S0()), value, unit });
  };
  const shownUnit = unit === "1" ? "" : unit === "1/s" ? "per s" : unit === "us" ? "µs" : unit === "mm2" ? "mm²" : unit;
  return html`<${Field} label=${tipLabel(label, hint)} required=${required} class=${cx("wz-q", cls)}>
    <div class="wz-q-row">
      <${NumberInput}
        value=${q ? q.value ?? null : null}
        onChange=${set}
        unit=${units.length > 1 ? null : shownUnit}
        integer=${integer}
        min=${min}
        placeholder=${placeholder}
        disabled=${disabled}
      />
      ${units.length > 1
        ? html`<${Select}
            class="wz-unit"
            value=${unit}
            options=${units.map((u) => ({ value: u, label: u }))}
            aria-label=${`${label}: unit`}
            disabled=${disabled}
            onChange=${(u) => onChange({ ...(q || S0()), unit: u, value: q ? q.value : null })}
          />`
        : null}
    </div>
    ${q && q.value !== null && q.value !== undefined && !disabled
      ? html`<${SourceControl} value=${q} sources=${sources} label=${`${label}: source`} onChange=${(s) => onChange({ ...q, ...s })} />`
      : null}
  </${Field}>`;
}

export function FactField({ label, hint, f, options, labels, onChange, required, sources, placeholder, class: cls }) {
  const set = (value) => onChange(value === "" || value === null || value === undefined ? null : { ...(f || S0()), value });
  return html`<${Field} label=${tipLabel(label, hint)} required=${required} class=${cx("wz-q", cls)}>
    ${options
      ? html`<${Select}
          value=${f ? f.value ?? "" : ""}
          placeholder="Choose…"
          options=${[{ value: "", label: "Not given" }, ...options.map((o) => ({ value: o, label: (labels && labels[o]) || o }))]}
          onChange=${set}
        />`
      : html`<${Input} value=${f ? f.value ?? "" : ""} placeholder=${placeholder} onChange=${set} />`}
    ${f && f.value !== "" && f.value !== null && f.value !== undefined
      ? html`<${SourceControl} value=${f} sources=${sources} label=${`${label}: source`} onChange=${(s) => onChange({ ...f, ...s })} />`
      : null}
  </${Field}>`;
}

export function ListFactField({ label, hint, f, options, labels, onChange, required, sources, class: cls }) {
  const values = (f && Array.isArray(f.value) && f.value) || [];
  const toggle = (o, on) => {
    const next = on ? [...values.filter((x) => x !== o), o] : values.filter((x) => x !== o);
    onChange({ ...(f || S0()), value: options.filter((x) => next.includes(x)).concat(next.filter((x) => !options.includes(x))) });
  };
  const uid = useUid("wz-list");
  return html`<div class=${cx("field wz-q", cls)} role="group" aria-labelledby=${uid}>
    <span class="field-label" id=${uid}>${tipLabel(label, hint)}${required ? html`<span class="field-req" aria-hidden="true">*</span>` : null}</span>
    <div class="wz-checks">
      ${options.map(
        (o) => html`<${Checkbox} key=${o} checked=${values.includes(o)} label=${(labels && labels[o]) || o} onChange=${(on) => toggle(o, on)} />`,
      )}
    </div>
    ${values.length
      ? html`<${SourceControl} value=${f} sources=${sources} label=${`${label}: source`} onChange=${(s) => onChange({ ...f, ...s })} />`
      : null}
  </div>`;
}

const listText = (v) => (Array.isArray(v) ? v.join(", ") : v === null || v === undefined ? "" : String(v));

/** A comma-separated list typed as text and reported as an array (numbers when `numeric`). */
export function ListInput({ value, onChange, numeric, placeholder, ...rest }) {
  const [text, setText] = useState(listText(value));
  const last = useRef(listText(value));
  useEffect(() => {
    const t = listText(value);
    if (t !== last.current) {
      last.current = t;
      setText(t);
    }
  }, [listText(value)]);
  const parse = (t) => {
    const parts = t.split(",").map((s) => s.trim()).filter(Boolean);
    return numeric ? parts.map((p) => (/^-?\d+(\.\d+)?$/.test(p) ? Number(p) : p)) : parts;
  };
  const bad = numeric && parse(text).some((p) => typeof p !== "number");
  return html`<${Input}
    value=${text}
    placeholder=${placeholder}
    invalid=${bad}
    onChange=${(t) => {
      setText(t);
      const arr = parse(t);
      last.current = listText(arr);
      onChange(arr.length ? arr : null);
    }}
    ...${rest}
  />`;
}

// ------------------------------------------------------------------------------------------------ layout
export function WizardSteps({ steps, current, onStep }) {
  const index = steps.findIndex((s) => s.id === current);
  return html`<ol class="stepper wz-steps" aria-label="Steps">
    ${steps.map((s, i) => {
      const state = i === index ? "current" : s.done ? "done" : "todo";
      return html`<li key=${s.id} class=${cx("step", `is-${state}`)} aria-current=${state === "current" ? "step" : undefined}>
        <button type="button" class="step-btn" aria-label=${`${i + 1}. ${s.label}`} data-tip=${s.label} onClick=${() => onStep(s.id)}>
          <span class="step-dot">${state === "done" ? html`<${Icon} name="check" size=${12} />` : i + 1}</span>
          <span class="step-label">${s.label}</span>
        </button>
      </li>`;
    })}
  </ol>`;
}

export function WizardLayout({ steps, step, onStep, title, intro, panel, footer, status, children }) {
  const root = useRef(null);
  const first = useRef(true);
  useEffect(() => {
    // a new step starts at its top: bring the steps back into view when they scrolled away
    if (first.current) {
      first.current = false;
      return;
    }
    const el = root.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
  }, [step]);
  return html`<div class="wz" ref=${root}>
    <${WizardSteps} steps=${steps} current=${step} onStep=${onStep} />
    <div class="wz-grid">
      <div class="wz-main">
        <${Card}
          title=${tipLabel(title, intro)}
          footer=${html`<div class="wz-foot">
            ${status ? html`<div class="wz-foot-status">${status}</div>` : null}
            <${Spacer} />
            ${footer}
          </div>`}
        >
          <div class="wz-body">${children}</div>
        </${Card}>
      </div>
      ${panel ? html`<aside class="wz-side" aria-label="Live check">${panel}</aside>` : null}
    </div>
  </div>`;
}

export function WzSection({ title, description, actions, children, class: cls }) {
  return html`<section class=${cx("wz-section", cls)}>
    ${title || actions
      ? html`<div class="wz-section-head">
          <div>
            ${title ? html`<h4 class="wz-section-title">${tipLabel(title, description)}</h4>` : null}
          </div>
          ${actions ? html`<div class="row gap-6">${actions}</div>` : null}
        </div>`
      : null}
    ${children}
  </section>`;
}

export function WzItem({ index, title, summary, open, onToggle, actions, children, invalid }) {
  const uid = useUid("wz-item");
  return html`<div class=${cx("wz-item", open && "is-open", invalid && "is-invalid")}>
    <div class="wz-item-head">
      <button type="button" class="wz-item-toggle" aria-expanded=${open ? "true" : "false"} aria-controls=${uid} onClick=${onToggle}>
        <${Icon} name="chevron-right" size=${14} class="wz-item-chevron" />
        ${index !== undefined ? html`<span class="wz-item-index">${index}</span>` : null}
        <span class="wz-item-title">${title}</span>
        ${summary ? html`<span class="wz-item-summary">${summary}</span>` : null}
      </button>
      ${actions ? html`<div class="wz-item-actions">${actions}</div>` : null}
    </div>
    ${open ? html`<div class="wz-item-body" id=${uid}>${children}</div>` : null}
  </div>`;
}

const sentence = (t) => {
  const s = String(t || "").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
};

const LIST_WORDS = { layers: "layer", work_items: "work item", buffers: "buffer", functions: "function", workloads: "workload" };
const UNION_TAGS = new Set(["crypto", "network_frames", "safety_function", "monitoring", "numeric_kernel", "conv", "matmul", "attention", "pool", "tensor"]);

/** "work_items.0.numeric_kernel.kernel: Field required" → "Work item 1 › kernel: a value is required". */
export function readableIssue(msg) {
  const text = String(msg || "");
  const m = /^([A-Za-z_][\w.[\]]*):\s+([^]*)$/.exec(text);
  if (!m || !/[._]/.test(m[1])) return text;
  const parts = m[1].split(/[.[\]]+/).filter(Boolean);
  const where = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const next = parts[i + 1];
    if (/^\d+$/.test(p)) continue;
    if (UNION_TAGS.has(p) && where.length) continue;
    if (next !== undefined && /^\d+$/.test(next)) {
      where.push(`${LIST_WORDS[p] || p.replace(/_/g, " ")} ${Number(next) + 1}`);
      i += 1;
    } else {
      where.push(p.replace(/_/g, " "));
    }
  }
  const what = m[2].replace(/^Value error, /, "").replace(/^Field required$/i, "a value is required").replace(/^Input should be /, "it should be ");
  return `${sentence(where.join(" › "))}: ${what}`;
}

export function LiveCheck({ res, busy, title = "Live check", idle, children }) {
  const errors = (res && res.errors) || [];
  const warnings = (res && res.warnings) || [];
  return html`<${Card} title=${tipLabel(title, "The exploration engine checks the draft as you type.")} class="wz-live">
    <div class="stack gap-12" aria-live="polite">
      <div class="wz-verdict">
        ${busy
          ? html`<${Spinner} size=${14} label="Checking…" />`
          : !res
            ? html`<span class="status status-muted"><${Icon} name="circle-dashed" size=${15} />${idle || "Fill in the fields to check the draft."}</span>`
            : res.ok
              ? html`<span class="status"><${Icon} name="circle-check" size=${15} />The draft is valid</span>`
              : html`<span class="status status-error"><${Icon} name="circle-x" size=${15} />${errors.length === 1 ? "1 problem to fix" : `${errors.length} problems to fix`}</span>`}
      </div>
      ${errors.length
        ? html`<ul class="wz-msgs is-error">${errors.map((e, i) => html`<li key=${i}><${Icon} name="circle-alert" size=${13} /><span>${sentence(readableIssue(engineText(String(e))))}</span></li>`)}</ul>`
        : null}
      ${warnings.length
        ? html`<ul class="wz-msgs">${warnings.map((w, i) => html`<li key=${i}><${Icon} name="triangle-alert" size=${13} /><span>${sentence(engineText(String(w).replace(/^warning:\s*/i, "")))}</span></li>`)}</ul>`
        : null}
      ${children}
    </div>
  </${Card}>`;
}

/** The compact verdict shown in the wizard's footer on narrow screens. */
export function FootStatus({ res, busy, onShow }) {
  const errors = (res && res.errors) || [];
  const content = busy
    ? html`<${Spinner} size=${13} label="Checking…" />`
    : !res
      ? null
      : res.ok
        ? html`<span class="status"><${Icon} name="circle-check" size=${14} />Valid</span>`
        : html`<span class="status status-error"><${Icon} name="circle-x" size=${14} />${errors.length === 1 ? "1 problem" : `${errors.length} problems`}</span>`;
  if (!content) return null;
  return html`<button type="button" class="wz-foot-check" onClick=${onShow} aria-label="Show the live check">${content}</button>`;
}

export function scrollToLive() {
  const el = document.querySelector(".wz-live");
  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
}

export { Button, Callout, IconButton, icon };
