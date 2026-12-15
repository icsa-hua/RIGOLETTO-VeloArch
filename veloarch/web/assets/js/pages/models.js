// Library › Models (#/library/models, #/library/models/:id): every analysed model, adding models (upload, sample,
// by hand), comparing several on hardware, and one model's analysis with its packages and the studies using it.
import { html, useState } from "../lib/preact.js";
import { download, downloadBlob, errorMessage, useApi, velo } from "../lib/api.js";
import { navigate } from "../lib/router.js";
import { fmtBytes, fmtFlops, fmtInt, fmtIntensity, fmtRatio, fmtShape, isNum, plural } from "../lib/format.js";
import { JobProgress, useJob } from "../lib/jobs.js";
import { StepStrip, reasonText, useStudy } from "../lib/study.js";
import { useSession } from "../lib/session.js";
import {
  Button,
  Callout,
  ColumnsMenu,
  Details,
  Dialog,
  EmptyState,
  ErrorPanel,
  Field,
  Input,
  Loading,
  Menu,
  PageHeader,
  RelTime,
  SearchInput,
  Select,
  Table,
  confirm,
  toast,
  visibleColumns,
} from "../lib/components.js";
import { AnalysisView } from "./velo/analysis_view.js";
import { ModelSource } from "./velo/model_source.js";
import { ModelStatus, TASKS, modelHref, modelSubtitle, rooflineHref, taskLabel } from "./velo/common.js";

const enc = encodeURIComponent;

// ------------------------------------------------------------------------------------------------ dialogs
function AddModelDialog({ open, initialMode, onClose }) {
  const [job, setJob] = useState(null);
  const [failed, setFailed] = useState(null);
  const tracked = useJob("velo", job && job.id, {
    onDone: (j) => {
      const m = j.result && j.result.model;
      setJob(null);
      onClose();
      if (m) {
        toast.success(`${m.name} is analysed.`, { title: "Model added" });
        navigate(modelHref(m.id));
      }
    },
    onFail: (j) => {
      setFailed(j);
      setJob(null);
    },
  });
  const close = () => {
    if (job) {
      toast.info("The analysis goes on; the model appears in the list when it is done.");
    }
    setJob(null);
    setFailed(null);
    onClose();
  };
  const picked = (m) => {
    onClose();
    toast.success(`${m.name} added.`);
    navigate(modelHref(m.id));
  };
  return html`<${Dialog}
    open=${open}
    size="lg"
    title="Add a model"
    onClose=${close}
    footer=${html`<${Button} variant="secondary" onClick=${close}>${job ? "Close" : "Cancel"}</${Button}>`}
  >
    <div class="stack gap-16">
      ${failed
        ? html`<${Callout} kind="error" title=${`${(failed.params && failed.params.name) || "The model"} could not be analysed`} onDismiss=${() => setFailed(null)}>
            ${failed.error || "The analysis failed."}
          </${Callout}>`
        : null}
      ${job
        ? html`${tracked.job ? html`<${JobProgress} job=${tracked.job} onCancel=${tracked.cancel} cancelling=${tracked.cancelling} />` : html`<${Loading} label="Starting the analysis…" />`}
            ${tracked.error ? html`<${Callout} kind="error">${errorMessage(tracked.error)}</${Callout}>` : null}`
        : null}
      <div hidden=${!!job}>
        <${ModelSource}
          modes=${["upload", "sample", "manual"]}
          initialMode=${initialMode}
          onStarted=${(j) => {
            setFailed(null);
            setJob(j);
          }}
          onPicked=${picked}
        />
      </div>
    </div>
  </${Dialog}>`;
}

function RenameModelDialog({ model, onClose, onSaved }) {
  const [name, setName] = useState(model.name);
  const [task, setTask] = useState(model.task_type || "other");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const problem = !name.trim() ? "Enter a name." : null;
  const save = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      const next = await velo.patch(`/api/models/${enc(model.id)}`, { name: name.trim(), task_type: task });
      toast.success("Model saved.");
      onSaved(next);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return html`<${Dialog}
    open=${true}
    size="sm"
    title="Rename model"
    onClose=${onClose}
    footer=${html`<${Button} variant="secondary" onClick=${onClose}>Cancel</${Button}><${Button} variant="primary" loading=${busy} onClick=${save}>Save</${Button}>`}
  >
    <form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); save(); }}>
      <${Field} label="Name" required error=${problem}><${Input} value=${name} onChange=${setName} maxlength="80" onEnter=${save} /></${Field}>
      <${Field} label="Task"><${Select} value=${task} onChange=${setTask} options=${TASKS} /></${Field}>
      ${error ? html`<${Callout} kind="error">${errorMessage(error)}</${Callout}>` : null}
      <button type="submit" hidden></button>
    </form>
  </${Dialog}>`;
}

async function deleteModel(model, studies) {
  const using = studies.filter((s) => s.model_id === model.id);
  const ok = await confirm({
    title: `Delete ${model.name}?`,
    message: using.length
      ? `${plural(using.length, "study uses", "studies use")} this model (${using.map((s) => s.name).join(", ")}): ${using.length === 1 ? "it needs" : "they need"} another model afterwards. The analysis and the uploaded files are deleted. This cannot be undone.`
      : "The analysis and the uploaded files are deleted. This cannot be undone.",
    confirmLabel: "Delete model",
    danger: true,
  });
  if (!ok) return false;
  try {
    await velo.del(`/api/models/${enc(model.id)}`);
    toast.success(`${model.name} deleted.`);
    return true;
  } catch (err) {
    toast(errorMessage(err), { kind: "error", title: "The model was not deleted" });
    return false;
  }
}

// ------------------------------------------------------------------------------------------------ list
// six columns by default (spec §10.7); memory, intensity, parameters, precision and the date are behind "Columns"
const LIST_COLUMNS = ["task_type", "input_shape", "operations", "status", "studies"];

function ModelList() {
  const models = useApi("/api/models");
  const { studies, openNewStudy, reloadList } = useStudy();
  const { unlocked } = useSession();
  const [adding, setAdding] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [selected, setSelected] = useState([]);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(LIST_COLUMNS);
  const list = models.data || [];
  const q = query.trim().toLowerCase();
  const rows = q ? list.filter((m) => `${m.name} ${taskLabel(m.task_type)}`.toLowerCase().includes(q)) : list;
  const usedBy = (id) => studies.filter((s) => s.model_id === id);
  const chosen = selected.filter((id) => list.some((m) => m.id === id));

  const columns = [
    { key: "name", label: "Name", sortable: true, render: (m) => html`<a href=${modelHref(m.id)}>${m.name}</a>` },
    { key: "task_type", label: "Task", sortable: true, muted: true, nowrap: true, render: (m) => taskLabel(m.task_type) },
    { key: "input_shape", label: "Input", mono: true, nowrap: true, render: (m) => (m.input_shape ? fmtShape(m.input_shape) : null) },
    { key: "operations", label: "Operations", align: "right", sortable: true, sortFirst: "desc", render: (m) => fmtFlops(m.operations) },
    { key: "memory_bytes", label: "Memory", align: "right", sortable: true, sortFirst: "desc", render: (m) => fmtBytes(m.memory_bytes) },
    { key: "arithmetic_intensity", label: "Intensity", align: "right", sortable: true, sortFirst: "desc", title: "Arithmetic intensity: operations per byte of memory traffic", render: (m) => fmtIntensity(m.arithmetic_intensity) },
    { key: "params", label: "Parameters", align: "right", sortable: true, sortFirst: "desc", render: (m) => (isNum(m.params) ? fmtInt(m.params) : null) },
    { key: "precision", label: "Precision", muted: true, render: (m) => (m.precision ? String(m.precision.value).toUpperCase() : null) },
    { key: "status", label: "Status", render: (m) => html`<${ModelStatus} model=${m} />` },
    { key: "studies", label: "Studies", align: "right", sortable: true, sortValue: (m) => usedBy(m.id).length, render: (m) => fmtInt(usedBy(m.id).length) },
    { key: "created_at", label: "Added", sortable: true, sortFirst: "desc", nowrap: true, render: (m) => html`<${RelTime} value=${m.created_at} />` },
    {
      key: "actions",
      label: "",
      className: "col-actions",
      render: (m) => html`<${Menu}
        label=${`Actions for ${m.name}`}
        items=${[
          { label: "Open", icon: "arrow-right", href: modelHref(m.id) },
          { label: "Start a study", icon: "flask-conical", onClick: () => openNewStudy({ model_id: m.id }) },
          { label: "Compare on hardware", icon: "chart-spline", href: rooflineHref({ models: [m.id] }) },
          { label: "Rename…", icon: "pencil", onClick: () => setRenaming(m) },
          { divider: true },
          {
            label: "Delete…",
            icon: "trash-2",
            danger: true,
            onClick: async () => {
              if (await deleteModel(m, studies)) {
                models.reload();
                reloadList();
              }
            },
          },
        ]}
      />`,
    },
  ];

  const header = html`<${PageHeader}
    title="Models"
    description="Every analysed model"
    actions=${html`
      ${list.length ? html`<${Button} icon="chart-spline" disabled=${!chosen.length} href=${chosen.length ? rooflineHref({ models: chosen }) : undefined} title=${chosen.length ? "Compare the selected models on hardware" : "Select models in the table first"}>Compare${chosen.length ? ` ${chosen.length}` : ""}</${Button}>` : null}
      <${Button} variant="primary" icon="plus" onClick=${() => setAdding(unlocked ? "upload" : "sample")}>Add model</${Button}>
    `}
  />`;

  let body;
  if (models.error) body = html`<${ErrorPanel} title="The models could not be loaded" error=${models.error} onRetry=${models.reload} />`;
  else if (!models.data) body = html`<${Loading} label="Loading the models…" />`;
  else if (!list.length) {
    body = html`<${EmptyState}
      icon="boxes"
      title="No models yet"
      action=${html`<${Button} variant="primary" icon="upload" onClick=${() => setAdding("upload")}>Upload a model</${Button}><${Button} icon="box" onClick=${() => setAdding("sample")}>Try a sample</${Button}>`}
    />`;
  } else {
    body = html`<div class="stack gap-12">
      <div class="row row-between">
        ${list.length > 8 ? html`<${SearchInput} value=${query} onChange=${setQuery} placeholder="Search models" ariaLabel="Search models" />` : html`<span></span>`}
        <${ColumnsMenu} columns=${columns} shown=${shown} onChange=${setShown} fixed=${["name"]} />
      </div>
      <${Loading} loading=${models.loading} label="Updating…">
        <${Table}
          columns=${visibleColumns(columns, shown, ["name"])}
          rows=${rows}
          selectable
          selected=${chosen}
          onSelect=${setSelected}
          defaultSort=${{ key: "created_at", dir: "desc" }}
          empty="No model matches the search."
          ariaLabel="Models"
        />
      </${Loading}>
    </div>`;
  }

  return html`${header}${body}
    <${AddModelDialog}
      open=${!!adding}
      initialMode=${adding}
      onClose=${() => {
        setAdding(null);
        models.reload();
      }}
    />
    ${renaming
      ? html`<${RenameModelDialog}
          model=${renaming}
          onClose=${() => setRenaming(null)}
          onSaved=${() => {
            setRenaming(null);
            models.reload();
            reloadList();
          }}
        />`
      : null}`;
}

// ------------------------------------------------------------------------------------------------ detail
function StudiesUsing({ model }) {
  const { studies } = useStudy();
  const using = studies.filter((s) => s.model_id === model.id);
  return html`<${Details} summary="Studies" meta=${using.length ? plural(using.length, "study", "studies") : "none yet"}>
    ${using.length
      ? html`<${Table}
          dense
          rows=${using}
          ariaLabel="Studies using this model"
          columns=${[
            { key: "name", label: "Study", nowrap: true, render: (s) => html`<a href=${`#/study/${enc(s.id)}`}>${s.name}</a>` },
            { key: "steps", label: "Progress", render: (s) => html`<${StepStrip} study=${s} size="sm" labels />` },
            { key: "use_case", label: "Use case", render: (s) => s.use_case_name || s.use_case },
            { key: "recommended", label: "Recommendation", render: (s) => s.recommended },
            { key: "updated_at", label: "Updated", nowrap: true, render: (s) => html`<${RelTime} value=${s.updated_at} />` },
          ]}
        />`
      : html`<p class="small muted">No study uses this model yet.</p>`}
  </${Details}>`;
}

function Packages({ model }) {
  const { studies } = useStudy();
  const handoffs = useApi("/api/handoffs");
  const legacy = ((handoffs.data || []).filter((h) => h.model_id === model.id));
  const attached = studies.filter((s) => s.model_id === model.id && s.steps && s.steps.usecase === "done");
  const rows = [
    ...attached.map((s) => ({
      key: `study:${s.id}`,
      name: s.name,
      what: s.use_case_name || s.use_case ? `Attached to ${s.use_case_name || s.use_case}` : "Attached to a use case",
      when: s.updated_at,
      url: `/api/studies/${enc(s.id)}/package`,
      ratio: null,
    })),
    ...legacy.map((h) => ({
      key: `pkg:${h.id}`,
      name: h.id,
      what: h.status === "failed" ? "Failed" : "Earlier package",
      when: h.created_at,
      url: `/api/handoffs/${enc(h.id)}/download`,
      ratio: h.airchitec && h.airchitec.crosscheck ? h.airchitec.crosscheck.ratio : null,
    })),
  ];
  return html`<${Details} summary="Packages (ONNX + handoff.json)" meta=${rows.length ? plural(rows.length, "package") : "none yet"}>
    ${handoffs.error
      ? html`<${Callout} kind="error">${errorMessage(handoffs.error)}</${Callout}>`
      : rows.length
        ? html`<${Table}
            dense
            rows=${rows}
            rowKey="key"
            ariaLabel="Model packages"
            columns=${[
              { key: "name", label: "Package of", className: "cell-strong" },
              { key: "what", label: "Status", muted: true },
              rows.some((r) => isNum(r.ratio))
                ? { key: "ratio", label: "Cross-check", align: "right", title: "Operations counted by the exploration engine ÷ VeloArch's", render: (r) => (isNum(r.ratio) ? fmtRatio(r.ratio) : null) }
                : null,
              { key: "when", label: "Made", nowrap: true, render: (r) => html`<${RelTime} value=${r.when} />` },
              { key: "dl", label: "", align: "right", className: "col-actions", render: (r) => html`<${Button} size="sm" variant="ghost" icon="download" onClick=${() => download(r.url)}>Download</${Button}>` },
            ].filter(Boolean)}
          />`
        : html`<p class="small muted">${model.kind === "manual" ? "A model entered by hand has no network to package." : model.handoff && !model.handoff.ready ? (model.handoff.blockers || []).map(reasonText).join(" ") : "Made when the model is attached to a use case (step 3)."}</p>`}
  </${Details}>`;
}

function ModelDetail({ id }) {
  const model = useApi(`/api/models/${enc(id)}`, [id]);
  const { studies, openNewStudy, reloadList } = useStudy();
  const [renaming, setRenaming] = useState(false);
  const m = model.data;
  const breadcrumb = [{ label: "Models", href: "#/library/models" }];
  if (model.error) {
    if (model.error.status === 404) {
      return html`<${PageHeader} title="Model not found" breadcrumb=${breadcrumb} />
        <${EmptyState} icon="boxes" title="This model does not exist" description="It may have been deleted." action=${html`<${Button} href="#/library/models" icon="arrow-left">All models</${Button}>`} />`;
    }
    return html`<${PageHeader} title="Model" breadcrumb=${breadcrumb} /><${ErrorPanel} title="The model could not be loaded" error=${model.error} onRetry=${model.reload} />`;
  }
  if (!m) return html`<${PageHeader} title="Model" breadcrumb=${breadcrumb} /><${Loading} label="Loading the model…" />`;
  const slug = m.name.replace(/[^\w.-]+/g, "_");
  return html`<${PageHeader}
      title=${m.name}
      breadcrumb=${breadcrumb}
      description=${modelSubtitle(m)}
      actions=${html`
        <${Button} icon="chart-spline" href=${rooflineHref({ models: [m.id] })}>Compare on hardware</${Button}>
        <${Button} variant="primary" icon="flask-conical" onClick=${() => openNewStudy({ model_id: m.id, name: m.name })}>Start a study</${Button}>
        <${Menu}
          label="More actions"
          variant="secondary"
          size="md"
          items=${[
            { label: "Rename…", icon: "pencil", onClick: () => setRenaming(true) },
            { label: "Download the analysis (JSON)", icon: "download", onClick: () => downloadBlob(JSON.stringify(m, null, 2), `${slug}.json`, "application/json") },
            { divider: true },
            {
              label: "Delete…",
              icon: "trash-2",
              danger: true,
              onClick: async () => {
                if (await deleteModel(m, studies)) {
                  reloadList();
                  navigate("/library/models");
                }
              },
            },
          ]}
        />
      `}
    />
    <${AnalysisView} model=${m} after=${html`<${StudiesUsing} model=${m} /><${Packages} model=${m} />`} />
    ${renaming
      ? html`<${RenameModelDialog}
          model=${m}
          onClose=${() => setRenaming(false)}
          onSaved=${(next) => {
            setRenaming(false);
            model.setData({ ...m, ...next });
            reloadList();
          }}
        />`
      : null}`;
}

export default function ModelsPage({ params }) {
  return params && params.id ? html`<${ModelDetail} key=${params.id} id=${params.id} />` : html`<${ModelList} />`;
}

