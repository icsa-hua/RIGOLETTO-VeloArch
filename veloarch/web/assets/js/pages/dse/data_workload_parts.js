/**
 * Dialogs of the Workloads library: the "New workload" chooser, the import of an ONNX model or a workload JSON
 * (POST /api/workloads/import, into a study's data) and the assignment of a workload to a use case.
 *
 * Exports
 *   NewWorkloadDialog{open, onClose, onImport, workloads}
 *   ImportDialog{open, onClose, existing: Set<id>, onAssign(workloadId)}
 *   AssignDialog{open, workload: {id, name, rate, layers}, onClose, onDone}
 *   slugId(text, prefix)        "My model.onnx" → "wl_my_model"
 *   ID_RX                       the exploration engine's document id rule
 */
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { air } from "../../lib/api.js";
import { fmtInt, fmtNum, isNum, plural } from "../../lib/format.js";
import { navigate } from "../../lib/router.js";
import {
  Badge,
  Button,
  Callout,
  Details,
  Dialog,
  Field,
  FileDrop,
  Icon,
  Input,
  NumberInput,
  Progress,
  Segmented,
  Select,
  confirm,
  icon,
  toast,
} from "../../lib/components.js";
import { LIB, WHY, engineText, errorText, useScope, useUseCases, useWrite, unitText } from "./data_common.js";

export const ID_RX = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PRECISIONS = ["int4", "int8", "int16", "int32", "fp8", "fp16", "bf16", "fp32", "fp64"];

export function slugId(text, prefix = "wl_") {
  const stem = String(text || "").replace(/\.[^.]*$/, "");
  const slug = stem.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 56);
  return slug ? (slug.startsWith(prefix) ? slug : `${prefix}${slug}`) : "";
}

export function idProblem(id, label = "id") {
  if (!id) return `Enter an ${label}.`;
  if (!ID_RX.test(id)) return "Use letters, digits, “_”, “.” and “-”, starting with a letter or a digit.";
  return null;
}

// ------------------------------------------------------------------------------------------------ chooser
function Option({ iconName, title, text, children }) {
  return html`<div class="dd-choice">
    <div class="dd-choice-icon" aria-hidden="true"><${Icon} name=${iconName} size=${18} /></div>
    <div class="dd-choice-body">
      <div class="dd-choice-title">${title}</div>
      ${text ? html`<p class="dd-choice-text">${text}</p>` : null}
      <div class="dd-choice-actions">${children}</div>
    </div>
  </div>`;
}

export function NewWorkloadDialog({ open, onClose, onImport, workloads }) {
  const [from, setFrom] = useState("");
  useEffect(() => {
    if (open && !from && workloads && workloads.length) setFrom(workloads[0].id);
  }, [open, workloads]);
  const options = (workloads || []).map((w) => ({ value: w.id, label: w.name && w.name !== w.id ? `${w.name} (${w.id})` : w.id }));
  return html`<${Dialog}
    open=${open}
    size="md"
    title="New workload"
    onClose=${onClose}
    footer=${html`<${Button} variant="secondary" onClick=${onClose}>Cancel</${Button}>`}
  >
    <div class="dd-choices">
      <${Option}
        iconName=${icon("boxes")}
        title="From a PyTorch model"
        text="Recommended: attach it in a study."
      >
        <${Button} size="sm" href=${LIB.models()} onClick=${onClose} iconRight="arrow-right">Open models</${Button}>
      </${Option}>
      <${Option} iconName=${icon("file-up")} title="Import a file" text="ONNX model or workload JSON.">
        <${Button} size="sm" icon="upload" onClick=${onImport}>Import…</${Button}>
      </${Option}>
      <${Option} iconName=${icon("pencil-ruler")} title="Describe by hand" text="Layers or other work, step by step.">
        <${Button} size="sm" href=${LIB.newWorkload()} onClick=${onClose} iconRight="arrow-right">Open wizard</${Button}>
      </${Option}>
      <${Option} iconName=${icon("copy")} title="Start from a copy" text="Copied values become your assumptions.">
        <div class="dd-choice-copy">
          <${Select} size="sm" value=${from} options=${options} aria-label="Workload to copy" onChange=${setFrom} />
          <${Button} size="sm" disabled=${!from} href=${from ? LIB.newWorkload(from) : undefined} onClick=${onClose}>Copy</${Button}>
        </div>
      </${Option}>
    </div>
  </${Dialog}>`;
}

// ------------------------------------------------------------------------------------------------ import
function parseDims(text) {
  const t = String(text || "").trim();
  if (!t) return { value: null, error: null };
  if (t.startsWith("{")) {
    try {
      const obj = JSON.parse(t);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("not an object");
      for (const [k, v] of Object.entries(obj)) if (!Number.isInteger(v) || v < 1) return { value: null, error: `“${k}” needs a whole number of at least 1.` };
      return { value: obj, error: null };
    } catch {
      return { value: null, error: "Write the sizes as name=value pairs, for example seq=128, tokens=64." };
    }
  }
  const obj = {};
  for (const part of t.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^([A-Za-z_][\w.-]*)\s*[=:]\s*(\d+)$/.exec(part);
    if (!m) return { value: null, error: "Write the sizes as name=value pairs, for example seq=128, tokens=64." };
    const n = Number(m[2]);
    if (n < 1) return { value: null, error: `“${m[1]}” needs a whole number of at least 1.` };
    obj[m[1]] = n;
  }
  return { value: obj, error: null };
}

/** The engine's import notes as sentences. */
function noteText(n) {
  const t = String(n || "")
    .replace(/^id set to '([^']+)'$/, "The id is set to “$1”.")
    .replace(/^AIrchitec workload schema ([\d.]+)$/, "Workload format version $1.");
  return engineText(t.charAt(0).toUpperCase() + t.slice(1));
}

function opList(map) {
  return Object.entries(map || {}).sort((a, b) => b[1] - a[1]);
}

export function ImportDialog({ open, onClose, existing, onAssign }) {
  const scope = useScope();
  const { needScenario, bump } = scope;
  const [file, setFile] = useState(null);
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [precision, setPrecision] = useState("");
  const [batch, setBatch] = useState(null);
  const [rate, setRate] = useState(null);
  const [dims, setDims] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setId("");
    setIdTouched(false);
    setPrecision("");
    setBatch(null);
    setRate(null);
    setDims("");
    setBusy(false);
    setProgress(null);
    setError(null);
    setResult(null);
    setTried(false);
  }, [open]);

  const isOnnx = !!file && /\.onnx$/i.test(file.name);
  const parsedDims = parseDims(dims);
  const problem = idProblem(id.trim(), "id for the workload");
  const exists = !!id.trim() && existing && existing.has(id.trim());
  const rateBad = rate !== null && !(rate > 0);
  const batchBad = batch !== null && !(Number.isInteger(batch) && batch >= 1);

  const chooseFile = (f) => {
    setFile(f);
    setError(null);
    if (f && (!idTouched || !id)) setId(slugId(f.name));
  };

  const submit = async () => {
    setTried(true);
    if (!file || problem || (isOnnx && (parsedDims.error || rateBad || batchBad))) return;
    if (exists) {
      const ok = await confirm({
        title: "Replace the workload?",
        message: `A workload with the id “${id.trim()}” exists in this study. Importing replaces it in this study's data; the base data does not change.`,
        confirmLabel: "Import and replace",
        danger: true,
      });
      if (!ok) return;
    }
    const name = await needScenario(WHY.import);
    if (!name) return;
    const fd = new FormData();
    fd.append("file", file, file.name);
    fd.append("scenario", name);
    fd.append("workload_id", id.trim());
    if (isOnnx) {
      if (precision) fd.append("precision", precision);
      if (batch !== null) fd.append("batch", String(batch));
      if (rate !== null) fd.append("rate", String(rate));
      if (parsedDims.value && Object.keys(parsedDims.value).length) fd.append("dims", JSON.stringify(parsedDims.value));
    }
    setBusy(true);
    setError(null);
    setProgress(0);
    try {
      const res = await air.upload("/api/workloads/import", fd, { onProgress: (f) => setProgress(f) });
      setResult(res);
      bump();
      toast.success(`Imported “${res.workload}”.`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  if (result) {
    const rep = result.report || {};
    const skipped = opList(rep.skipped);
    const unsupported = opList(rep.unsupported);
    const notes = rep.notes || [];
    return html`<${Dialog}
      open=${open}
      size="md"
      title="Workload imported"
      description=${result.workload}
      onClose=${onClose}
      footer=${html`
        <${Button} variant="secondary" onClick=${onClose}>Close</${Button}>
        <${Button} variant="secondary" icon="target" onClick=${() => onAssign && onAssign(result.workload)}>Assign</${Button}>
        <${Button} variant="primary" iconRight="arrow-right" onClick=${() => { onClose(); navigate(LIB.workload(result.workload)); }}>Open workload</${Button}>
      `}
    >
      <div class="stack gap-12">
        ${unsupported.length
          ? html`<${Callout} kind="warning" title=${`${plural(unsupported.length, "operation")} not modelled: counted as zero`} />`
          : html`<p class="row gap-6"><${Icon} name="circle-check" size=${15} />${plural(rep.layers || 0, "layer")} imported</p>`}
        ${unsupported.length || skipped.length || (rep.warnings || []).length || notes.length || rep.batch_source
          ? html`<${Details} summary="Import details">
              <div class="stack gap-12">
                ${unsupported.length
                  ? html`<p class="small">Not modelled: ${unsupported.map(([op, n], k) => html`${k ? ", " : ""}<b>${op}</b> × ${fmtInt(n)}`)}</p>`
                  : null}
                ${skipped.length
                  ? html`<div class="stack gap-6">
                      <span class="small muted">Skipped as data movement (no compute):</span>
                      <div class="row row-wrap gap-6">${skipped.map(([op, n]) => html`<${Badge} key=${op} variant="subtle" size="sm">${op} × ${fmtInt(n)}</${Badge}>`)}</div>
                    </div>`
                  : null}
                ${rep.batch_source ? html`<p class="small muted">Batch: ${engineText(rep.batch_source)}.</p>` : null}
                ${(rep.warnings || []).length
                  ? html`<ul class="wz-msgs">${rep.warnings.map((w, i) => html`<li key=${i}><${Icon} name="triangle-alert" size=${13} /><span>${engineText(w)}</span></li>`)}</ul>`
                  : null}
                ${notes.length
                  ? html`<ul class="wz-msgs">${notes.map((w, i) => html`<li key=${i}><${Icon} name="info" size=${13} /><span>${noteText(w)}</span></li>`)}</ul>`
                  : null}
              </div>
            </${Details}>`
          : null}
      </div>
    </${Dialog}>`;
  }

  return html`<${Dialog}
    open=${open}
    size="md"
    title="Import a workload"
    onClose=${busy ? null : onClose}
    footer=${html`
      <${Button} variant="secondary" disabled=${busy} onClick=${onClose}>Cancel</${Button}>
      <${Button} variant="primary" icon="upload" loading=${busy} onClick=${submit}>${exists ? "Import and replace" : "Import"}</${Button}>
    `}
  >
    <form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); submit(); }}>
      ${scope.isBase ? html`<p class="small muted">Saving asks you to open or create a study.</p>` : null}
      <${Field} label="File" required error=${tried && !file ? "Choose an .onnx or .json file." : null}>
        <${FileDrop} accept=".onnx,.json" file=${file} onFile=${chooseFile} disabled=${busy} hint=".onnx or .json" />
      </${Field}>
      ${isOnnx
        ? html`<${Field} label="Rate" error=${tried && rateBad ? "Enter a rate above 0." : null}>
            <${NumberInput} value=${rate} onChange=${setRate} min=${0} unit="per s" placeholder="e.g. 30" />
          </${Field}>`
        : null}
      ${exists
        ? html`<${Callout} kind="warning" title=${`“${id.trim()}” exists: importing replaces it`} />`
        : null}
      <${Details} summary="Advanced" open=${!!(tried && (problem || (isOnnx && (batchBad || parsedDims.error))))}>
        <div class="form-stack">
          <${Field} label="Workload id" required error=${tried || idTouched ? (id ? problem : tried ? problem : null) : null}>
            <${Input}
              value=${id}
              mono
              placeholder="wl_my_model"
              autocomplete="off"
              spellcheck="false"
              onChange=${(v) => {
                setId(v);
                setIdTouched(true);
              }}
            />
          </${Field}>
          ${isOnnx
            ? html`<div class="form-grid dd-import-grid">
                <${Field} label="Precision">
                  <${Select}
                    value=${precision}
                    options=${[{ value: "", label: "From the model" }, ...PRECISIONS.map((p) => ({ value: p, label: p }))]}
                    onChange=${setPrecision}
                  />
                </${Field}>
                <${Field} label="Batch" error=${tried && batchBad ? "Enter a whole number of at least 1." : null}>
                  <${NumberInput} value=${batch} onChange=${setBatch} integer min=${1} placeholder="From the model" />
                </${Field}>
                <${Field} label="Named dimension sizes" error=${parsedDims.error}>
                  <${Input} value=${dims} onChange=${setDims} mono placeholder="seq=128" autocomplete="off" spellcheck="false" />
                </${Field}>
              </div>`
            : null}
        </div>
      </${Details}>
      ${busy && progress !== null
        ? html`<${Progress} value=${progress < 1 ? progress : null} indeterminate=${progress >= 1} label=${progress < 1 ? "Uploading the file…" : "Reading the model…"} />`
        : null}
      ${error ? html`<${Callout} kind="error" title="The import failed">${errorText(error)}</${Callout}>` : null}
      <button type="submit" hidden></button>
    </form>
  </${Dialog}>`;
}

// ------------------------------------------------------------------------------------------------ assign
const ROLE_OPTIONS = [
  { value: "primary", label: "Primary", title: "Required: the architecture must run it" },
  { value: "optional", label: "Optional", title: "Taken into account when it fits" },
];

export function AssignDialog({ open, workload, onClose, onDone }) {
  const ucs = useUseCases();
  const write = useWrite();
  const scope = useScope();
  const [uc, setUc] = useState("");
  const [role, setRole] = useState("primary");
  const [rate, setRate] = useState(null);
  const [deadline, setDeadline] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    setUc("");
    setRole("primary");
    setRate(null);
    setDeadline(null);
    setBusy(false);
    setError(null);
    setTried(false);
  }, [open, workload && workload.id]);

  const wid = workload && workload.id;
  const assignedRole = useMemo(() => {
    const m = {};
    for (const u of ucs.list) {
      const entry = (u.workloads || []).find((w) => w.ref === wid);
      if (entry) m[u.id] = entry.role;
    }
    return m;
  }, [ucs.list, wid]);
  const options = ucs.list.map((u) => ({
    value: u.id,
    label: assignedRole[u.id] ? `${u.name} (assigned, ${assignedRole[u.id]})` : u.name,
  }));
  const wRate = workload && workload.rate && isNum(workload.rate.value) ? workload.rate : null;
  const needsRate = workload && workload.layers > 0 && !wRate;
  const rateBad = rate !== null && !(rate > 0);
  const deadlineBad = deadline !== null && !(deadline > 0);

  const submit = async () => {
    setTried(true);
    if (!uc || rateBad || deadlineBad) return;
    setBusy(true);
    setError(null);
    try {
      const res = await write("/assign", { uc, workload: wid, role, rate, deadline_ms: deadline }, { reason: WHY.assign });
      if (res === null) {
        setBusy(false);
        return;
      }
      toast.success(`“${workload.name || wid}” is assigned to ${ucs.name(uc)}.`);
      if (onDone) onDone(uc);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return html`<${Dialog}
    open=${open}
    size="sm"
    title="Assign to a use case"
    description=${workload ? workload.name || wid : null}
    onClose=${busy ? null : onClose}
    footer=${html`
      <${Button} variant="secondary" disabled=${busy} onClick=${onClose}>Cancel</${Button}>
      <${Button} variant="primary" loading=${busy} onClick=${submit}>${uc && assignedRole[uc] ? "Update assignment" : "Assign"}</${Button}>
    `}
  >
    <form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); submit(); }}>
      ${scope.isBase ? html`<p class="small muted">Saving asks you to open or create a study.</p>` : null}
      <${Field} label="Use case" required error=${tried && !uc ? "Choose a use case." : null}>
        <${Select} value=${uc} placeholder=${ucs.loading ? "Loading…" : "Choose a use case…"} options=${options} onChange=${setUc} />
      </${Field}>
      <${Field} label="Role">
        <${Segmented} value=${role} onChange=${setRole} options=${ROLE_OPTIONS} ariaLabel="Role" />
      </${Field}>
      <div class="form-grid">
        <${Field} label="Rate" hint=${needsRate && rate === null ? "Needed: the workload has no rate." : null} error=${tried && rateBad ? "Enter a rate above 0." : null}>
          <${NumberInput} value=${rate} onChange=${setRate} min=${0} unit="per s" placeholder=${wRate ? String(wRate.value) : "e.g. 30"} />
        </${Field}>
        <${Field} label="Deadline" error=${tried && deadlineBad ? "Enter a deadline above 0." : null}>
          <${NumberInput} value=${deadline} onChange=${setDeadline} min=${0} unit="ms" placeholder="Optional" />
        </${Field}>
      </div>
      ${error ? html`<${Callout} kind="error" title="The assignment failed">${errorText(error)}</${Callout}>` : null}
      <button type="submit" hidden></button>
    </form>
  </${Dialog}>`;
}
