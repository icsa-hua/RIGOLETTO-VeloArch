// Study step 3 · Use case (#/study/<id>/usecase): a compact list of the use cases on the left; choosing one opens the
// side panel on the right with its key facts, "Use my model: Replace / Add", the rate and deadline (precision and the
// use case's details under Advanced / Details) and one "Attach model" button. Attaching runs a VeloArch job (export →
// check → add to the study data → assign); afterwards the panel shows one success line and "Continue", with the
// operation-count cross-check, operators and import notes in a closed Details (the Report lists all of it).
// Data: GET /api/studies/{id}, …/usecase-preview?uc=, PATCH …, POST …/attach; use cases from the exploration engine
// (GET /airchitec/api/ucs?scenario=<study data>, /airchitec/api/ucs/{uc}).
import { html, useEffect, useMemo, useRef, useState } from "../../lib/preact.js";
import { air, errorMessage, useApi, velo, withScenario } from "../../lib/api.js";
import { DASH, fmtFlops, fmtInt, fmtNum, isNum, plural } from "../../lib/format.js";
import { useScenario } from "../../lib/store.js";
import { useJob } from "../../lib/jobs.js";
import { StepFooter, stepHref, useStudy } from "../../lib/study.js";
import {
  Button,
  Callout,
  Details,
  EmptyState,
  ErrorPanel,
  Field,
  Icon,
  IconButton,
  InfoTip,
  KeyValue,
  Loading,
  NumberInput,
  PageHeader,
  Progress,
  Segmented,
  Select,
  Table,
  confirm,
  toast,
  useMediaQuery,
} from "../../lib/components.js";
import {
  CritBars,
  PlainText,
  ReadyMark,
  UcCard,
  cardHref,
  keyClasses,
  topCriteria,
  ucHref,
  useAirVocab,
  useUcDetails,
  words,
} from "../dse/uc_common.js";

const enc = encodeURIComponent;
const STAGES = [
  { id: "exporting", label: "Exporting" },
  { id: "validating", label: "Checking" },
  { id: "importing", label: "Adding" },
  { id: "assigning", label: "Assigning" },
];
const FALLBACK_PRECISIONS = ["int4", "int8", "int16", "int32", "fp8", "fp16", "bf16", "fp32", "fp64"];

export default function UseCaseStep() {
  const { study } = useStudy();
  if (!study) return null;
  return html`<${UseCaseStepBody} key=${study.id} />`;
}

function UseCaseStepBody() {
  const { study, update, refresh } = useStudy();
  const { rev } = useScenario();
  const scope = study.scenario;
  const ucs = useApi(() => air.get(withScenario("/api/ucs", scope)), [scope, rev], { enabled: !!scope });
  const list = ucs.data || [];
  const details = useUcDetails(list.map((u) => u.id), scope);
  const model = useApi(() => velo.get(`/api/models/${enc(study.model_id)}`), [study.model_id], { enabled: !!study.model_id && !study.model_missing });
  const [picking, setPicking] = useState(null);
  const selected = study.use_case;
  const attach = study.attach || { status: "none" };
  const attachedTo = attach.status === "done" ? attach.use_case : null;
  const panelRef = useRef(null);
  const stacked = useMediaQuery("(max-width: 1099px)");

  const choose = async (uc) => {
    if (uc === selected || picking) return;
    if (attach.status === "running") {
      toast.warning("Wait until the model is attached.");
      return;
    }
    if (attachedTo) {
      const from = list.find((u) => u.id === attachedTo);
      const ok = await confirm({
        title: "Change the use case?",
        message: `Your model is attached to ${from ? from.name : attachedTo}. Changing removes it there, undoes this study's other changes to that use case and clears the exploration results.`,
        confirmLabel: "Change use case",
        danger: true,
      });
      if (!ok) return;
    }
    setPicking(uc);
    try {
      await update({ use_case: uc });
      if (stacked && panelRef.current) panelRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      toast.error(errorMessage(err), { title: "The use case was not changed" });
    } finally {
      setPicking(null);
    }
  };

  const noModel = !study.model_id || study.model_missing;
  const blocked = !noModel && study.steps && study.steps.usecase === "blocked" ? (study.blocked_reason || {}).usecase : null;
  const m = model.data;

  return html`<${PageHeader} title="Use case" />
    ${noModel
      ? html`<${EmptyState}
          icon="boxes"
          title="Add a model first"
          action=${html`<${Button} variant="primary" icon="arrow-left" href=${stepHref(study.id, "model")}>Go to model</${Button}>`}
        />`
      : html`
          ${blocked
            ? html`<${Callout}
                kind="warning"
                title="This model cannot be attached"
                class="mb-16"
                actions=${html`<${Button} size="sm" href=${stepHref(study.id, "model")} icon="arrow-left">Change model</${Button}>`}
              >${blocked}</${Callout}>`
            : null}
          <div class="ucs-layout">
            <section class="ucs-list-col" aria-labelledby="ucs-list-title">
              <div class="ucs-list-head">
                <h2 class="ucs-list-title" id="ucs-list-title">Choose a use case</h2>
                <${IconButton} icon="external-link" label="Open the use-case library" href=${ucHref.list()} />
              </div>
              ${ucs.error && !ucs.data
                ? html`<${ErrorPanel} title="The use cases could not be loaded" error=${ucs.error} onRetry=${ucs.reload} />`
                : !ucs.data
                  ? html`<${Loading} label="Loading the use cases…" />`
                  : !list.length
                    ? html`<${EmptyState}
                        icon="target"
                        title="No use cases yet"
                        action=${html`<${Button} href=${ucHref.create()} icon="plus">New use case</${Button}>`}
                      />`
                    : html`<div class="uc-list" role="radiogroup" aria-label="Use case">
                        ${list.map((u) => {
                          const incomplete = (u.incomplete || []).length > 0;
                          return html`<${UcCard}
                            key=${u.id}
                            u=${u}
                            detail=${details.details[u.id]}
                            selectable
                            selected=${u.id === selected}
                            disabled=${(incomplete && u.id !== selected) || !!picking}
                            disabledReason=${incomplete ? "Incomplete: it cannot be explored yet." : null}
                            onSelect=${choose}
                          />`;
                        })}
                      </div>`}
            </section>
            <aside class="ucs-panel scroll-anchor" ref=${panelRef} aria-label="The chosen use case">
              ${selected
                ? html`<${SelectedUseCase}
                    key=${selected}
                    study=${study}
                    uc=${selected}
                    entry=${list.find((u) => u.id === selected)}
                    detail=${details.details[selected]}
                    model=${m}
                    blocked=${blocked}
                    refresh=${refresh}
                    update=${update}
                  />`
                : html`<div class="ucs-panel-empty"><${EmptyState} bare compact icon="target" title="Pick a use case" /></div>`}
            </aside>
          </div>
        `}
    <${StepFooter}
      study=${study}
      step="usecase"
      next=${attach.status === "done"
        ? { label: "Continue to exploration" }
        : attach.status === "running"
          ? { disabled: true, reason: "Wait for the model to be attached." }
          : undefined}
    />`;
}

// ------------------------------------------------------------------------------------------------ the side panel
function SelectedUseCase({ study, uc, entry, detail, model, blocked, refresh, update }) {
  const preview = useApi(() => velo.get(`/api/studies/${enc(study.id)}/usecase-preview`, { query: { uc } }), [study.id, uc, study.attach && study.attach.status]);
  const p = preview.data;
  const name = (p && p.name) || (entry && entry.name) || uc;
  return html`<div class="card ucs-card">
    <div class="ucs-card-head">
      <div class="ucs-card-title">
        <h2>${name}</h2>
        ${entry && (entry.incomplete || []).length ? html`<${ReadyMark} incomplete=${entry.incomplete} compact />` : null}
      </div>
      <${IconButton} icon="external-link" label=${`Open ${name} in the library`} href=${ucHref.page(uc)} />
    </div>
    <div class="ucs-card-body">
      <${KeyFacts} detail=${detail} preview=${p} />
      ${preview.error && !p
        ? html`<${ErrorPanel} title="The use case could not be read" error=${preview.error} onRetry=${preview.reload} />`
        : p
          ? html`<${HowToUse}
              key=${`${uc}|${study.attach && study.attach.status}`}
              study=${study}
              uc=${uc}
              entry=${entry}
              detail=${detail}
              preview=${p}
              model=${model}
              blocked=${blocked}
              refresh=${refresh}
              update=${update}
              name=${name}
            />`
          : html`<${Loading} label="Reading the use case…" />`}
    </div>
  </div>`;
}

/** Three or four facts that say most about the use case. */
function KeyFacts({ detail, preview }) {
  const classes = detail ? keyClasses(detail.profile, 6) : [];
  const pick = (prefix) => classes.find((c) => c.name.startsWith(prefix));
  const rows = [pick("power"), pick("area"), pick("ai")].filter(Boolean).map((c) => [c.label, c.value]);
  const wl = detail ? detail.workloads || [] : preview ? preview.assumed_workloads || [] : null;
  const dnn = wl ? wl.filter((w) => (w.layers || 0) > 0 || w.has_layers).length : 0;
  if (wl) rows.push(["Workloads", `${fmtInt(wl.length)}${dnn ? ` · ${plural(dnn, "AI model")}` : ""}`]);
  if (!rows.length) return html`<${Loading} label="Reading the profile…" />`;
  return html`<${KeyValue} dense items=${rows} class="ucs-facts" />`;
}

// ------------------------------------------------------------------------------------------------ how the model joins
const sentence = (t) => {
  const x = String(t || "").trim();
  if (!x) return x;
  const first = x.charAt(0).toUpperCase() + x.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
};

function sameNum(a, b) {
  return isNum(a) && isNum(b) ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) : a === b || (a == null && b == null);
}

function HowToUse({ study, uc, entry, detail, preview, model, blocked, refresh, update, name }) {
  const vocab = useAirVocab();
  const suggested = preview.suggested || {};
  const suggestedName = (preview.assumed_workloads || []).find((w) => w.id === suggested.workload_id);
  const initial = () => ({
    mode: study.mode || "replace",
    rate: isNum(study.rate) ? study.rate : isNum(suggested.rate) ? suggested.rate : null,
    deadline: isNum(study.deadline_ms) ? study.deadline_ms : isNum(suggested.deadline_ms) && !isNum(study.rate) ? suggested.deadline_ms : null,
    precision: (study.precision && study.precision.value) || (model && model.precision && model.precision.value) || "",
  });
  const [form, setForm] = useState(initial);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const dnn = (preview.would_replace || []).length;

  // the model record may arrive after the form was created: take its detected precision when none is set
  useEffect(() => {
    if (!form.precision && model && model.precision && model.precision.value) set({ precision: model.precision.value });
  }, [model]);

  const detected = model && model.precision ? model.precision : null;
  const precisions = useMemo(() => {
    const list = (vocab.data && vocab.data.precisions) || FALLBACK_PRECISIONS;
    return form.precision && !list.includes(form.precision) ? [form.precision, ...list] : list;
  }, [vocab.data, form.precision]);

  const sourceOf = (field) => {
    const value = field === "rate" ? form.rate : form.deadline;
    const saved = field === "rate" ? study.rate : study.deadline_ms;
    const basis = field === "rate" ? study.rate_basis : study.deadline_basis;
    const sug = field === "rate" ? suggested.rate : suggested.deadline_ms;
    if (!isNum(value)) return field === "rate" ? "Inferences per second your model must sustain. Required." : "Time allowed for one inference. Optional: empty means no deadline.";
    if (isNum(saved) && sameNum(value, saved)) return basis ? sentence(basis) : "Entered for this study.";
    if (isNum(sug) && sameNum(value, sug)) return suggested.basis ? sentence(suggested.basis) : "Suggested by the use case.";
    return "Entered by you.";
  };
  const basisFor = (field) => {
    const value = field === "rate" ? form.rate : form.deadline;
    const sug = field === "rate" ? suggested.rate : suggested.deadline_ms;
    const saved = field === "rate" ? study.rate : study.deadline_ms;
    const basis = field === "rate" ? study.rate_basis : study.deadline_basis;
    if (isNum(saved) && sameNum(value, saved) && basis) return basis;
    if (isNum(sug) && sameNum(value, sug) && suggested.basis) return suggested.basis;
    return null;
  };
  const precisionBasis = () => {
    if (detected && form.precision === detected.value) return detected.basis || "detected by VeloArch";
    if (study.precision && form.precision === study.precision.value && study.precision.basis) return study.precision.basis;
    return "chosen in this study";
  };

  const attach = study.attach || { status: "none" };
  const [jobId, setJobId] = useState(attach.status === "running" ? attach.job_id : null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(null);
  const job = useJob("velo", jobId, {
    onDone: () => {
      refresh();
      toast.success(`Model attached to ${name}.`);
    },
    onFail: () => refresh(),
  });

  useEffect(() => {
    if (attach.status === "running" && attach.job_id && attach.job_id !== jobId) setJobId(attach.job_id);
  }, [attach.status, attach.job_id]);

  const settingsChanged =
    form.mode !== (study.mode || "replace") ||
    !sameNum(form.rate, study.rate) ||
    !sameNum(form.deadline, study.deadline_ms) ||
    form.precision !== ((study.precision && study.precision.value) || "");

  const problem = blocked
    ? "This model cannot be attached."
    : !isNum(form.rate) || form.rate <= 0
      ? "Enter the rate first."
      : form.deadline !== null && (!isNum(form.deadline) || form.deadline <= 0)
        ? "The deadline must be above 0, or empty."
        : !form.precision
          ? "Choose the precision under Advanced."
          : null;

  const start = async () => {
    if (problem) return;
    setStarting(true);
    setStartError(null);
    try {
      await update({
        mode: form.mode,
        rate: form.rate,
        rate_basis: basisFor("rate"),
        deadline_ms: isNum(form.deadline) ? form.deadline : null,
        deadline_basis: isNum(form.deadline) ? basisFor("deadline") : null,
        precision: { value: form.precision, basis: precisionBasis() },
      });
      const submitted = await velo.post(`/api/studies/${enc(study.id)}/attach`);
      setJobId(submitted && (submitted.id || submitted.job_id));
      refresh();
    } catch (err) {
      setStartError(err);
    } finally {
      setStarting(false);
    }
  };

  const running = !!jobId && (!job.job || job.job.active) && !job.error;
  const state = running || starting ? "running" : attach.status;
  const editable = state !== "running";
  const done = state === "done" && attach.use_case === study.use_case;
  const outdated = done && (attach.outdated || settingsChanged);

  const modeTip =
    form.mode === "replace"
      ? dnn
        ? `Replace: your model takes the place of the ${plural(dnn, "AI workload")} the use case assumes; the other workloads stay.`
        : "Replace: the use case assumes no AI workload yet, so your model is simply added."
      : "Add: your model runs next to everything the use case runs, so the design must carry both.";

  return html`<div class="ucs-form">
      <${Field} label=${html`Use my model<${InfoTip} text=${modeTip} />`}>
        <${Segmented}
          full
          value=${form.mode}
          onChange=${(v) => set({ mode: v })}
          disabled=${!editable}
          ariaLabel="Use my model"
          options=${[
            { value: "replace", label: "Replace", icon: "replace" },
            { value: "add", label: "Add", icon: "plus" },
          ]}
        />
      </${Field}>
      <div class="ucs-form-2">
        <${Field} label=${html`Rate<${InfoTip} text=${sourceOf("rate")} />`} required>
          <${NumberInput} value=${form.rate} onChange=${(v) => set({ rate: v })} min=${0} unit="/s" disabled=${!editable} placeholder="e.g. 30" />
        </${Field}>
        <${Field} label=${html`Deadline<${InfoTip} text=${sourceOf("deadline")} />`}>
          <${NumberInput} value=${form.deadline} onChange=${(v) => set({ deadline: v })} min=${0} unit="ms" disabled=${!editable} placeholder="none" />
        </${Field}>
      </div>
      <${Details} summary="Advanced" meta=${form.precision || null}>
        <div class="stack gap-12">
          <${Field} label="Precision" required hint=${detected ? `Detected: ${detected.value} (${detected.basis || "from the model"}).` : "Not detected."}>
            <${Select} value=${form.precision} onChange=${(v) => set({ precision: v })} disabled=${!editable} placeholder="Choose a precision" options=${precisions.map((x) => ({ value: x, label: x }))} />
          </${Field}>
          ${isNum(suggested.rate) && suggestedName && !sameNum(form.rate, suggested.rate)
            ? html`<div><${Button} size="sm" variant="ghost" icon="rotate-ccw" disabled=${!editable} onClick=${() => set({ rate: suggested.rate, deadline: isNum(suggested.deadline_ms) ? suggested.deadline_ms : form.deadline })}>
                Use assumed values
              </${Button}><${InfoTip} text=${`${suggestedName.name}: ${fmtNum(suggested.rate, 4)} /s${isNum(suggested.deadline_ms) ? `, ${fmtNum(suggested.deadline_ms, 4)} ms` : ""}`} /></div>`
            : null}
          ${study.workload_id || attach.workload_id
            ? html`<${KeyValue} dense items=${[["Workload id", html`<code>${attach.workload_id || study.workload_id}</code>`]]} />`
            : null}
        </div>
      </${Details}>
      <${UseCaseDetails} uc=${uc} entry=${entry} detail=${detail} preview=${preview} mode=${form.mode} />
      <div class="ucs-action">
        ${state === "running"
          ? html`<${AttachProgress} job=${job} starting=${starting} onCancel=${job.job && job.job.active ? job.cancel : null} cancelling=${job.cancelling} />
              ${job.error ? html`<p class="small muted">The progress could not be followed: ${errorMessage(job.error)}</p>` : null}`
          : done && !outdated
            ? html`<div class="ucs-done" role="status">
                <span class="row gap-6"><${Icon} name="circle-check" size=${16} /><strong>Attached</strong>${(attach.replaced || []).length && form.mode === "replace" ? html`<span class="muted">· replaces ${plural(attach.replaced.length, "workload")}</span>` : null}</span>
              </div>`
            : html`
                ${state === "failed" && !startError
                  ? html`<${Callout} kind="error" title="The model was not attached">${attach.error || "No reason was given."}</${Callout}>`
                  : outdated
                    ? html`<${Callout} kind="warning" title="Settings changed: attach again to apply them" />`
                    : job.job && job.job.status === "cancelled"
                      ? html`<${Callout} kind="info" title="Attaching was cancelled" />`
                      : null}
                ${startError ? html`<${Callout} kind="error" title="Attaching could not start">${errorMessage(startError)}</${Callout}>` : null}
                <${Button} variant="primary" icon="link" class="ucs-attach-btn" loading=${starting} disabled=${!!problem} title=${problem || undefined} onClick=${start}>
                  ${done || state === "failed" ? "Attach again" : "Attach model"}
                </${Button}>
                ${problem ? html`<span class="small muted ucs-problem">${problem}</span>` : null}
              `}
      </div>
      ${done ? html`<${AttachDetails} study=${study} />` : null}
    </div>`;
}

/** What the use case requires and runs now: closed by default; the Report lists the same. */
function UseCaseDetails({ uc, entry, detail, preview, mode }) {
  const classes = detail ? keyClasses(detail.profile, 12) : [];
  const top = topCriteria(entry ? entry.heatmap : detail ? (detail.profile.heatmap || []).map((h) => ({ key: h.key, importance: h.importance && h.importance.value })) : [], 5);
  const host = detail && detail.host;
  const rows = preview.assumed_workloads || [];
  const replaces = new Set(preview.would_replace || []);
  const columns = [
    { key: "name", label: "Workload", render: (w) => html`<span data-tip=${w.id}>${w.name}</span>` },
    { key: "rate", label: "Rate", align: "right", render: (w) => (isNum(w.rate) ? html`<span class="num nowrap">${fmtNum(w.rate, 4)} /s</span>` : html`<span class="dash">${DASH}</span>`) },
    {
      key: "fate",
      label: "With your model",
      render: (w) =>
        mode === "replace" && replaces.has(w.id)
          ? html`<span class="status status-warning"><${Icon} name="replace" size=${14} />Replaced</span>`
          : html`<span class="status status-muted"><${Icon} name="check" size=${14} />Stays</span>`,
    },
  ];
  return html`<${Details} summary="Use-case details" meta=${plural(rows.length, "workload")}>
    <div class="stack gap-16">
      ${top.length ? html`<div><div class="ucs-sub">Most important</div><${CritBars} items=${top} /></div>` : null}
      ${detail
        ? html`<${KeyValue}
            dense
            items=${[
              ...classes.map((c) => [c.label, c.value]),
              ["Platform", detail.platform ? words(detail.platform) : DASH],
              ["Host core", host ? html`<a href=${cardHref(host.id)}>${host.name || host.id}</a>` : DASH],
              ["Owner", detail.owner_label || (detail.profile.owner && detail.profile.owner.value) || DASH],
            ]}
          />`
        : null}
      <div>
        <div class="ucs-sub">${preview.attached ? "Workloads before your model" : "Workloads it runs now"}</div>
        <${Table} dense columns=${columns} rows=${rows} rowKey="id" empty="No workload yet." ariaLabel="Workloads of the use case" />
      </div>
    </div>
  </${Details}>`;
}

// ------------------------------------------------------------------------------------------------ attach
function stageIndex(stage) {
  const i = STAGES.findIndex((s) => s.id === stage);
  return stage === "done" ? STAGES.length : i;
}

function AttachProgress({ job, onCancel, cancelling, starting }) {
  const j = job.job;
  const current = j ? stageIndex(j.stage) : starting ? -1 : 0;
  const label = current >= 0 && current < STAGES.length ? STAGES[current].label : "Starting";
  return html`<div class="ucs-progress" aria-live="polite">
    <div class="row gap-8">
      <span class="spinner" aria-hidden="true"></span>
      <span class="strong">${label}…</span>
      <span class="small muted num">${Math.max(0, current) + 1}/${STAGES.length}</span>
      <span class="spacer"></span>
      ${onCancel && j && j.active ? html`<${Button} size="sm" variant="ghost" loading=${cancelling} onClick=${onCancel}>Cancel</${Button}>` : null}
    </div>
    <${Progress} value=${Math.max(0, current) + 0.5} max=${STAGES.length} showValue=${false} label=${j && j.message ? j.message : "Attaching the model"} />
  </div>`;
}

/** The record of the attach: cross-check, operators and notes, closed by default (all of it is in the Report). */
function AttachDetails({ study }) {
  const a = study.attach || {};
  const cc = a.crosscheck || {};
  const unsupported = Object.entries(a.unsupported || {});
  const skipped = Object.entries(a.skipped || {});
  const ratio = isNum(cc.ratio) ? cc.ratio : null;
  const differs = ratio !== null && Math.abs(ratio - 1) > 0.02;
  const warn = unsupported.length > 0 || differs || (a.warnings || []).length > 0;
  return html`<${Details}
    summary="Attach details"
    meta=${warn ? html`<span class="row gap-4"><${Icon} name="triangle-alert" size=${13} />${unsupported.length ? plural(unsupported.length, "unsupported operator") : differs ? "counts differ" : "notes"}</span>` : ratio !== null ? "counts agree" : null}
  >
    <div class="stack gap-12">
      <${KeyValue}
        dense
        items=${[
          ["VeloArch count", isNum(cc.veloarch_ops) ? fmtFlops(cc.veloarch_ops) : DASH],
          ["Engine count", isNum(cc.airchitec_ops) ? fmtFlops(cc.airchitec_ops) : DASH],
          ["Ratio", ratio !== null ? html`${ratio.toFixed(ratio >= 10 ? 1 : 3)}×<${InfoTip} text=${differs ? "The counts differ: the ONNX export can fuse or split layers, or the engine reads a layer type differently. The exploration uses the engine's count." : "Both count 2 operations per multiply-accumulate over the convolution and linear layers."} />` : DASH],
          ["Layers imported", isNum(a.layers) ? fmtInt(a.layers) : DASH],
          (a.replaced || []).length ? ["Replaces", a.replaced.join(", ")] : null,
          a.workload_id ? ["Workload id", html`<code>${a.workload_id}</code>`] : null,
        ].filter(Boolean)}
      />
      ${unsupported.length
        ? html`<div><div class="ucs-sub">Not supported (left out of the cost)</div><ul class="op-list">${unsupported.map(([op, n]) => html`<li key=${op}><code>${op}</code><span class="muted">× ${fmtInt(n)}</span></li>`)}</ul></div>`
        : null}
      ${skipped.length
        ? html`<div><div class="ucs-sub">No compute cost</div><ul class="op-list">${skipped.map(([op, n]) => html`<li key=${op}><code>${op}</code><span class="muted">× ${fmtInt(n)}</span></li>`)}</ul></div>`
        : null}
      ${(a.warnings || []).length
        ? html`<div><div class="ucs-sub">Import notes</div><ul class="plain-list small">${a.warnings.map((w, i) => html`<li key=${i}><${PlainText} t=${w} /></li>`)}</ul></div>`
        : null}
      <div><${Button} size="sm" icon="download" href=${`/api/studies/${enc(study.id)}/package`} download="">Download package</${Button}></div>
    </div>
  </${Details}>`;
}
