/**
 * Choosing a model: upload a PyTorch file, analyse a bundled sample, pick an analysed model from the library, or
 * enter totals by hand. Used by the home page, study step 1 and the library's "Add model" dialog.
 *
 * Exports
 *   ModelSource{modes = ["upload", "sample"], onStarted(job, {name}), onPicked(model), excludeId, compact,
 *               submitLabel, initialMode}
 *     onStarted   an analysis job was accepted (POST /api/models or /api/models/from-sample → 202 job)
 *     onPicked    an analysed model was chosen ("library") or a model entered by hand was created ("manual")
 *   UploadForm, SampleList, LibraryPicker, ManualForm   the four parts, usable on their own
 *   While the session is locked, own model files are closed (loading one runs its code): "upload" shows a locked
 *   block with Unlock instead of the form, and ModelSource opens on the samples (unless initialMode says otherwise).
 *   On a server without an unlock password "upload" is not offered at all.
 */
import { html, useEffect, useState } from "../../lib/preact.js";
import { errorMessage, upload, useApi, velo } from "../../lib/api.js";
import { fmtFlops, fmtShape, parseShape } from "../../lib/format.js";
import { useApp } from "../../lib/store.js";
import { LockedBlock, useSession } from "../../lib/session.js";
import {
  Button,
  Callout,
  Details,
  EmptyState,
  Field,
  FileDrop,
  InfoTip,
  Input,
  Loading,
  NumberInput,
  Progress,
  SearchInput,
  Segmented,
  Select,
  Table,
  icon,
} from "../../lib/components.js";
import { DEFAULT_SHAPE, ModelStatus, SHAPE_PRESETS, TASKS, taskLabel } from "./common.js";

const MODES = {
  upload: { value: "upload", label: "Upload", icon: "upload" },
  sample: { value: "sample", label: "Try a sample", icon: "box" },
  library: { value: "library", label: "From the library", icon: "library" },
  manual: { value: "manual", label: "By hand", icon: "pencil" },
};

const stem = (name) => String(name || "").replace(/\.[^.]+$/, "").slice(0, 80);

// ------------------------------------------------------------------------------------------------ upload
export function UploadForm({ onStarted, submitLabel = "Analyse model", compact }) {
  const { info } = useApp();
  const codeAllowed = !(info && info.features && info.features.code_upload === false);
  const maxMb = info && info.limits && info.limits.max_upload_mb;
  const [weights, setWeights] = useState(null);
  const [code, setCode] = useState(null);
  const [name, setName] = useState("");
  const [named, setNamed] = useState(false);
  const [task, setTask] = useState("classification");
  const [shape, setShape] = useState(DEFAULT_SHAPE.classification);
  const [shapeTouched, setShapeTouched] = useState(false);
  const [touched, setTouched] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);

  let shapeError = null;
  try {
    parseShape(shape);
  } catch (err) {
    shapeError = err.message;
  }
  const weightsError = !weights ? "Choose the model file (.pt or .pth)." : null;
  const nameError = !name.trim() ? "Enter a name." : null;

  const chooseWeights = (file) => {
    setWeights(file);
    if (file && !named) setName(stem(file.name));
  };
  const chooseTask = (value) => {
    setTask(value);
    if (!shapeTouched) setShape(DEFAULT_SHAPE[value] || shape);
  };

  const submit = async () => {
    setTouched(true);
    if (weightsError || shapeError || nameError || progress !== null) return;
    const form = new FormData();
    form.append("weights", weights, weights.name);
    if (code) form.append("code", code, code.name);
    form.append("name", name.trim());
    form.append("task_type", task);
    form.append("input_shape", parseShape(shape).join(","));
    setError(null);
    setProgress(0);
    try {
      const job = await upload("/api/models", form, { onProgress: setProgress });
      setProgress(null);
      onStarted(job, { name: name.trim() });
    } catch (err) {
      setProgress(null);
      setError(err);
    }
  };

  const uploading = progress !== null;
  const listId = `${compact ? "c" : "f"}-shape-presets`;
  return html`<form novalidate class=${compact ? "form-stack velo-upload is-compact" : "form-stack velo-upload"} onSubmit=${(e) => { e.preventDefault(); submit(); }}>
    <${Field}
      label=${html`Model file<${InfoTip} text=${`TorchScript, a whole saved model, a checkpoint or a state dict (.pt / .pth)${maxMb ? `, up to ${maxMb} MB` : ""}. The model runs once on an all-zero input in a separate process.`} />`}
      required
      error=${touched ? weightsError : null}
    >
      <${FileDrop}
        accept=".pt,.pth"
        file=${weights}
        onFile=${chooseWeights}
        label="Drop a .pt or .pth file, or click to choose"
        hint=${maxMb ? `Up to ${maxMb} MB` : null}
        disabled=${uploading}
      />
    </${Field}>
    <div class="form-grid velo-upload-fields">
      <${Field} label="Name" required error=${touched ? nameError : null}>
        <${Input}
          value=${name}
          onChange=${(v) => {
            setName(v);
            setNamed(true);
          }}
          maxlength="80"
          placeholder="e.g. ResNet-18"
          disabled=${uploading}
        />
      </${Field}>
      <${Field} label="Task">
        <${Select} value=${task} onChange=${chooseTask} options=${TASKS} disabled=${uploading} />
      </${Field}>
      <${Field}
        label=${html`Input shape<${InfoTip} text="Batch, channels, height, width — e.g. 1,3,224,224. The task sets a common shape." />`}
        required
        error=${touched || shapeTouched ? shapeError : null}
      >
        <${Input}
          value=${shape}
          onChange=${(v) => {
            setShape(v);
            setShapeTouched(true);
          }}
          mono
          spellcheck="false"
          list=${listId}
          disabled=${uploading}
        />
        <datalist id=${listId}>${SHAPE_PRESETS.map((p) => html`<option key=${p.value} value=${p.value}>${p.label}</option>`)}</datalist>
      </${Field}>
    </div>
    <${Details} summary="Class file (.py)" meta="needed for a state dict" open=${!!code}>
      <${Field} label="Model class file">
        <${FileDrop}
          accept=".py"
          file=${code}
          onFile=${setCode}
          icon="file-code"
          label=${codeAllowed ? "Drop the .py file that defines the model" : "Class file uploads are turned off on this server"}
          hint="Needed when the file holds only weights (a state dict) or a custom class"
          disabled=${uploading || !codeAllowed}
        />
      </${Field}>
    </${Details}>
    ${error ? html`<${Callout} kind="error" title="The model was not accepted">${errorMessage(error)}</${Callout}>` : null}
    ${uploading ? html`<${Progress} value=${progress} label=${progress < 1 ? "Uploading the model" : "Starting the analysis"} />` : null}
    <div class="row">
      <${Button} type="submit" variant="primary" icon="play" loading=${uploading}>${submitLabel}</${Button}>
    </div>
  </form>`;
}

// ------------------------------------------------------------------------------------------------ samples
export function SampleList({ onStarted, actionLabel = "Analyse" }) {
  const samples = useApi("/api/samples");
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const start = async (s) => {
    setBusy(s.id);
    setError(null);
    try {
      const job = await velo.post("/api/models/from-sample", { sample_id: s.id });
      onStarted(job, { name: s.name, sample: s });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };
  if (samples.error) return html`<div class="stack gap-12"><${Callout} kind="error" title="The samples could not be loaded" actions=${html`<${Button} size="sm" icon="refresh-cw" onClick=${samples.reload}>Try again</${Button}>`}>${errorMessage(samples.error)}</${Callout}></div>`;
  return html`<div class="stack gap-12">
    ${error ? html`<${Callout} kind="error" title="The sample was not started">${errorMessage(error)}</${Callout}>` : null}
    <${Loading} loading=${samples.loading} label="Loading the samples…">
      <ul class="velo-samples">
        ${(samples.data || []).map(
          (s) => html`<li key=${s.id} class=${s.available ? "velo-sample" : "velo-sample is-unavailable"}>
            <div class="velo-sample-main">
              <div class="velo-sample-head">
                <span class="velo-sample-name">${s.name}</span>
                ${s.description || !s.available ? html`<${InfoTip} text=${s.available ? s.description : s.reason || "Not available on this server."} />` : null}
              </div>
              <div class="velo-sample-meta">${taskLabel(s.task_type)} · <span class="mono">${fmtShape(s.input_shape)}</span>${s.available ? null : " · not available"}</div>
            </div>
            <${Button}
              size="sm"
              variant=${s.available ? "secondary" : "ghost"}
              icon="play"
              disabled=${!s.available || (busy && busy !== s.id)}
              loading=${busy === s.id}
              onClick=${() => start(s)}
              ariaLabel=${`${actionLabel} ${s.name}`}
            >${actionLabel}</${Button}>
          </li>`,
        )}
      </ul>
    </${Loading}>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ library
export function LibraryPicker({ onPicked, excludeId, actionLabel = "Use this model" }) {
  const models = useApi("/api/models");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(null);
  const list = (models.data || []).filter((m) => m.id !== excludeId);
  const q = query.trim().toLowerCase();
  const rows = q ? list.filter((m) => `${m.name} ${m.task_type}`.toLowerCase().includes(q)) : list;
  if (models.error) return html`<div class="stack gap-12"><${Callout} kind="error" title="The models could not be loaded" actions=${html`<${Button} size="sm" icon="refresh-cw" onClick=${models.reload}>Try again</${Button}>`}>${errorMessage(models.error)}</${Callout}></div>`;
  if (models.data && !list.length) {
    return html`<div class="stack gap-12"><${EmptyState} compact icon="boxes" title="No other analysed models" /></div>`;
  }
  const pick = async (m) => {
    setBusy(m.id);
    try {
      await onPicked(m);
    } finally {
      setBusy(null);
    }
  };
  return html`<div class="stack gap-12">
    ${list.length > 6 ? html`<${SearchInput} value=${query} onChange=${setQuery} placeholder="Search models" ariaLabel="Search models" />` : null}
    <${Table}
      dense
      loading=${models.loading && !models.data}
      rows=${rows}
      maxHeight=${360}
      stickyHeader
      empty="No model matches the search."
      ariaLabel="Analysed models"
      columns=${[
        { key: "name", label: "Model", className: "cell-strong" },
        { key: "task_type", label: "Task", muted: true, render: (m) => taskLabel(m.task_type) },
        { key: "input_shape", label: "Input", mono: true, nowrap: true, render: (m) => (m.input_shape ? fmtShape(m.input_shape) : "–") },
        { key: "operations", label: "Operations", align: "right", render: (m) => fmtFlops(m.operations) },
        { key: "status", label: "Status", render: (m) => html`<${ModelStatus} model=${m} />` },
        {
          key: "use",
          label: "",
          align: "right",
          className: "col-actions",
          render: (m) => html`<${Button} size="sm" loading=${busy === m.id} disabled=${!!busy && busy !== m.id} onClick=${() => pick(m)}>${actionLabel}</${Button}>`,
        },
      ]}
    />
  </div>`;
}

// ------------------------------------------------------------------------------------------------ manual
const OPS_UNITS = [
  { value: "1e9", label: "GFLOP" },
  { value: "1e12", label: "TFLOP" },
];
const MEM_UNITS = [
  { value: "1e6", label: "MB" },
  { value: "1e9", label: "GB" },
];

export function ManualForm({ onPicked, submitLabel = "Add model" }) {
  const [name, setName] = useState("");
  const [task, setTask] = useState("other");
  const [ops, setOps] = useState(null);
  const [opsUnit, setOpsUnit] = useState("1e9");
  const [mem, setMem] = useState(null);
  const [memUnit, setMemUnit] = useState("1e6");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const problems = {
    name: !name.trim() ? "Enter a name." : null,
    ops: !(ops > 0) ? "Enter the operations per inference." : null,
    mem: !(mem > 0) ? "Enter the memory traffic per inference." : null,
  };
  const submit = async () => {
    setTouched(true);
    if (problems.name || problems.ops || problems.mem) return;
    setBusy(true);
    setError(null);
    try {
      const model = await velo.post("/api/models/manual", {
        name: name.trim(),
        task_type: task,
        operations: ops * Number(opsUnit),
        memory_bytes: mem * Number(memUnit),
      });
      await onPicked(model);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return html`<form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); submit(); }}>
    <p class="small muted">Totals per inference. No layers: hardware comparison only.</p>
    <div class="form-grid">
      <${Field} label="Name" required error=${touched ? problems.name : null}>
        <${Input} value=${name} onChange=${setName} maxlength="80" placeholder="e.g. Keyword spotter" />
      </${Field}>
      <${Field} label="Task"><${Select} value=${task} onChange=${setTask} options=${TASKS} /></${Field}>
    </div>
    <div class="form-grid">
      <${Field} label="Operations" required error=${touched ? problems.ops : null} hint="Per inference; 1 multiply-accumulate = 2 FLOPs">
        <div class="velo-unit-input">
          <${NumberInput} value=${ops} onChange=${setOps} min=${0} placeholder="e.g. 3.6" />
          <${Select} value=${opsUnit} onChange=${setOpsUnit} options=${OPS_UNITS} aria-label="Unit of the operations" />
        </div>
      </${Field}>
      <${Field} label="Memory traffic" required error=${touched ? problems.mem : null} hint="Bytes moved per inference">
        <div class="velo-unit-input">
          <${NumberInput} value=${mem} onChange=${setMem} min=${0} placeholder="e.g. 57" />
          <${Select} value=${memUnit} onChange=${setMemUnit} options=${MEM_UNITS} aria-label="Unit of the memory traffic" />
        </div>
      </${Field}>
    </div>
    ${error ? html`<${Callout} kind="error" title="The model was not added">${errorMessage(error)}</${Callout}>` : null}
    <div class="row"><${Button} type="submit" variant="primary" icon="plus" loading=${busy}>${submitLabel}</${Button}></div>
  </form>`;
}

// ------------------------------------------------------------------------------------------------ all together
export function ModelSource({ modes: given = ["upload", "sample"], onStarted, onPicked, excludeId, compact, submitLabel, initialMode }) {
  const { unlocked, can_unlock: canUnlock } = useSession();
  // a server without an unlock password offers no uploads of own model files at all (loading one runs its code)
  const modes = !unlocked && !canUnlock && given.length > 1 ? given.filter((m) => m !== "upload") : given;
  const [mode, setMode] = useState(() => {
    if (initialMode && modes.includes(initialMode)) return initialMode;
    return modes[0] === "upload" && !unlocked && modes.includes("sample") ? "sample" : modes[0];
  });
  useEffect(() => {
    if (!modes.includes(mode)) setMode(modes[0]);
  }, [modes.join(",")]);
  return html`<div class="stack gap-16 velo-source">
    ${modes.length > 1
      ? html`<${Segmented} value=${mode} onChange=${setMode} options=${modes.map((m) => (m === "upload" && !unlocked ? { ...MODES.upload, icon: icon("lock") } : MODES[m]))} ariaLabel="How to add the model" />`
      : null}
    ${mode === "upload"
      ? unlocked
        ? html`<${UploadForm} onStarted=${onStarted} compact=${compact} submitLabel=${submitLabel} />`
        : html`<${LockedBlock} title="Your own model" />`
      : null}
    ${mode === "sample" ? html`<${SampleList} onStarted=${onStarted} />` : null}
    ${mode === "library" ? html`<${LibraryPicker} onPicked=${onPicked} excludeId=${excludeId} />` : null}
    ${mode === "manual" ? html`<${ManualForm} onPicked=${onPicked} />` : null}
  </div>`;
}

