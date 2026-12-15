// Study step 1 — Model (#/study/:id/model): choose the study's model (upload, sample or an analysed model from the
// library), follow its analysis, then read the analysis. Switching the model asks first (later steps are reset).
import { html, useEffect, useState } from "../../lib/preact.js";
import { errorMessage, useApi } from "../../lib/api.js";
import { fmtElapsed } from "../../lib/format.js";
import { JobProgress, useJob } from "../../lib/jobs.js";
import { StepFooter, useStudy } from "../../lib/study.js";
import { Button, Callout, Card, ErrorPanel, InfoTip, Loading, Menu, PageHeader, confirm, toast } from "../../lib/components.js";
import { AnalysisView } from "../velo/analysis_view.js";
import { ModelSource } from "../velo/model_source.js";
import { modelHref, modelSubtitle, pendingAnalysis } from "../velo/common.js";

const enc = encodeURIComponent;

function resetMessage(study) {
  const attached = study.attach && study.attach.status === "done";
  const explored = !!study.exploration;
  if (attached || explored) {
    return `It is detached from ${study.use_case_name || study.use_case || "its use case"}${explored ? " and the explorations are reset" : ""}. The hardware choice is kept.`;
  }
  return "The hardware choice is kept.";
}

/** A plain error sentence: capitalised, with `code` spans shown as code. */
function ErrorText({ text }) {
  const s = String(text || "");
  const t = s.charAt(0).toUpperCase() + s.slice(1);
  return t.split("`").map((part, i) => (i % 2 ? html`<code key=${i}>${part}</code>` : part));
}

// The job view changes its root (progress card → error callout) when it re-renders on its own: it always renders
// inside one stable <div>, otherwise the bundled Preact can misplace it among the page's other root nodes.
function AnalysisJob(props) {
  return html`<div class="velo-job-slot"><${AnalysisJobView} ...${props} /></div>`;
}

function AnalysisJobView({ jobId, name, onDone, onFail, onDismiss }) {
  const { job, error, cancel, cancelling } = useJob("velo", jobId, { onDone, onFail });
  const lost = !!error && !job;
  useEffect(() => {
    if (lost) onFail();
  }, [lost]);
  if (lost) {
    return html`<${Callout}
      kind="error"
      title="The analysis cannot be followed"
      actions=${html`<${Button} size="sm" onClick=${onDismiss}>Choose a model</${Button}>`}
    >${errorMessage(error)}</${Callout}>`;
  }
  if (job && job.status === "failed") {
    return html`<${Callout}
      kind="error"
      title=${`${name || "The model"} could not be analysed`}
      actions=${html`<${Button} size="sm" variant="primary" icon="rotate-ccw" onClick=${onDismiss}>Choose another model</${Button}>`}
    >
      <${ErrorText} text=${job.error || "The analysis failed."} />
      ${job.errorDetails ? html`<details class="details mt-8"><summary>Details</summary><pre class="code mt-8">${job.errorDetails}</pre></details>` : null}
    </${Callout}>`;
  }
  if (job && job.status === "cancelled") {
    return html`<${Callout} kind="info" title="The analysis was cancelled" actions=${html`<${Button} size="sm" onClick=${onDismiss}>Choose a model</${Button}>`} />`;
  }
  return html`<${Card} class="velo-job" title=${html`Analysing ${name || "the model"}<${InfoTip} text="The model runs once in a separate process. You can leave this page; the result appears here." />`}>
    ${job ? html`<${JobProgress} job=${job} onCancel=${cancel} cancelling=${cancelling} />` : html`<${Loading} label="Starting…" />`}
  </${Card}>`;
}

export default function StudyModelPage() {
  const { study, update } = useStudy();
  const [pending, setPending] = useState(() => pendingAnalysis.get(study.id));
  const [failed, setFailed] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const hasModel = !!study.model_id && !study.model_missing;
  const model = useApi(hasModel ? `/api/models/${enc(study.model_id)}` : null, [study.model_id], { enabled: hasModel });

  // another study opened in the same page: forget this one's view state
  useEffect(() => {
    setPending(pendingAnalysis.get(study.id));
    setFailed(false);
    setChoosing(false);
  }, [study.id]);

  const startedAnalysis = (job, { name }) => {
    const value = { job: job.id, name };
    pendingAnalysis.set(study.id, value);
    setPending(value);
    setFailed(false);
    setChoosing(false);
  };

  const finishAnalysis = async (job) => {
    const m = job.result && job.result.model;
    pendingAnalysis.clear(study.id);
    if (!m) {
      setPending(null);
      return;
    }
    try {
      if (m.id !== study.model_id) await update({ model_id: m.id });
      setPending(null);
      // the step footer already offers "Continue to hardware"; the toast only confirms
      toast.success(`${m.name} analysed${job.elapsed_s ? ` (${fmtElapsed(job.elapsed_s)})` : ""}.`);
    } catch (err) {
      setPending(null);
      toast(errorMessage(err), { kind: "error", title: "The model was analysed but not added to the study" });
    }
  };

  const pick = async (m) => {
    try {
      await update({ model_id: m.id });
      setChoosing(false);
      toast.success(`${m.name} is the study's model.`);
    } catch (err) {
      toast(errorMessage(err), { kind: "error", title: "The model was not chosen" });
    }
  };

  const changeModel = async () => {
    const ok = await confirm({
      title: "Use another model in this study?",
      message: resetMessage(study),
      confirmLabel: "Choose another model",
    });
    if (ok) setChoosing(true);
  };

  const analysing = !!pending;
  const showSource = !analysing && (!hasModel || choosing);
  const m = model.data;

  let body;
  if (analysing) {
    body = html`<${AnalysisJob}
      key=${pending.job}
      jobId=${pending.job}
      name=${pending.name}
      onDone=${finishAnalysis}
      onFail=${() => {
        pendingAnalysis.clear(study.id);
        setFailed(true);
      }}
      onDismiss=${() => {
        pendingAnalysis.clear(study.id);
        setPending(null);
        setFailed(false);
        setChoosing(hasModel);
      }}
    />`;
  } else if (showSource) {
    body = html`<div class="stack gap-16">
      ${study.model_missing
        ? html`<${Callout} kind="warning" title="The study's model was deleted. Choose a model." />`
        : null}
      <${Card}
        title=${hasModel ? "Choose another model" : "Choose the model"}
        actions=${hasModel ? html`<${Button} size="sm" variant="ghost" onClick=${() => setChoosing(false)}>Keep ${study.model_name}</${Button}>` : null}
      >
        <${ModelSource}
          modes=${["upload", "sample", "library"]}
          onStarted=${startedAnalysis}
          onPicked=${pick}
          excludeId=${hasModel ? study.model_id : null}
          submitLabel="Analyse"
        />
      </${Card}>
    </div>`;
  } else if (model.error) {
    body = html`<${ErrorPanel} title="The analysis could not be loaded" error=${model.error} onRetry=${model.reload} />`;
  } else if (!m) {
    body = html`<${Loading} label="Loading the analysis…" />`;
  } else {
    body = html`<${AnalysisView} model=${m} />`;
  }

  // title only (spec §10.1); the model's name and shape are a meta line of names and numbers
  const meta = hasModel && m && !showSource
    ? html`<span class="velo-model-head"><span class="velo-model-name">${m.name}</span><span class="velo-model-meta">${modelSubtitle(m)}</span></span>`
    : null;
  const actions = hasModel && !showSource && !analysing
    ? html`<${Button} icon="replace" onClick=${changeModel}>Change model</${Button}>
        <${Menu} label="More actions" variant="secondary" size="md" items=${[{ label: "Open in the library", icon: "library", href: modelHref(study.model_id) }]} />`
    : null;

  return html`<${PageHeader} title="Model" meta=${meta} actions=${actions} />
    ${body}
    <${StepFooter}
      study=${study}
      step="model"
      next=${analysing && !failed
        ? { disabled: true, reason: "Wait for the analysis to finish." }
        : !hasModel
          ? { disabled: true, reason: "Choose a model first." }
          : undefined}
    />`;
}
