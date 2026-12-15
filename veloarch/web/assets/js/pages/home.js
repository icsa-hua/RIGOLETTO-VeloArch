// Home (#/): the studies. First run: a hero "Start with a PyTorch model" (upload or try a sample) that creates the
// model (an analysis job) and a study, then opens step 1. Afterwards: the list of studies with their progress.
import { html, useState } from "../lib/preact.js";
import { errorMessage } from "../lib/api.js";
import { navigate } from "../lib/router.js";
import { useApp } from "../lib/store.js";
import { useSession } from "../lib/session.js";
import { STEPS, StepStrip, stepHref, studyProgress, uniqueName, useStudy } from "../lib/study.js";
import { Button, Callout, EmptyState, Icon, InfoTip, Loading, Menu, PageHeader, RelTime, Spinner, toast } from "../lib/components.js";
import { ModelSource } from "./velo/model_source.js";
import { pendingAnalysis } from "./velo/common.js";

const enc = encodeURIComponent;

// one-line hints of the steps (tooltips only: the row shows the names)
const FLOW = {
  model: "Operations, memory traffic and layers",
  hardware: "Roofline on accelerator targets",
  usecase: "Attach the model to an application",
  explore: "Search the architecture design space",
  results: "The recommended architecture",
  report: "One report for the whole study",
};

/** Starts a study for an analysis that was just accepted, then opens step 1 (which follows the analysis). */
function useStartStudy() {
  const { create, studies } = useStudy();
  return async (job, { name }) => {
    try {
      const study = await create({ name: uniqueName(name || "New study", studies) });
      pendingAnalysis.set(study.id, { job: job.id, name });
      navigate(stepHref(study.id, "model"));
    } catch (err) {
      toast(`${errorMessage(err)} The analysis goes on: the model will appear in the library.`, { kind: "error", title: "The study was not created" });
      navigate("/library/models");
    }
  };
}

function Flow() {
  const { airAvailable } = useApp();
  return html`<ol class="home-flow" aria-label="The steps of a study">
    ${STEPS.map(
      (s, i) => html`<li key=${s.id} class=${!airAvailable && ["usecase", "explore", "results"].includes(s.id) ? "home-flow-step is-muted" : "home-flow-step"} data-tip=${FLOW[s.id]}>
        <span class="home-flow-num" aria-hidden="true">${i + 1}</span>
        <span class="home-flow-label">${s.label}</span>
      </li>`,
    )}
  </ol>`;
}

/**
 * "Start with a PyTorch model": upload or sample → a new study at step 1. `first` (no studies yet) adds the six
 * steps as a numbered row of names.
 */
function Hero({ first }) {
  const start = useStartStudy();
  const { airAvailable, ready } = useApp();
  return html`<section class=${first ? "home-hero is-first" : "home-hero"} aria-labelledby="home-hero-title">
    <div class="home-hero-head">
      <h2 id="home-hero-title" class="home-hero-title">Start with a PyTorch model</h2>
      <${InfoTip} text="VeloArch analyses the model, compares it on hardware, then the exploration engine recommends an accelerator architecture for your use case." />
    </div>
    ${first ? html`<${Flow} />` : null}
    ${ready && !airAvailable && first
      ? html`<${Callout} kind="info" title="Exploration engine not installed: see Settings." />`
      : null}
    <div class="home-hero-body">
      <${ModelSource} modes=${["upload", "sample"]} onStarted=${start} submitLabel="Analyse" compact=${!first} />
    </div>
  </section>`;
}

function StudyRowStatus({ s }) {
  const status = s.exploration && s.exploration.status;
  if (status === "running" || status === "queued") {
    return html`<span class="status"><${Spinner} size=${13} />Exploring</span>`;
  }
  if (s.recommended) return html`<span class="home-rec" title=${s.recommended}>${s.recommended}</span>`;
  if (status === "failed") return html`<span class="status status-error"><${Icon} name="circle-x" size=${14} />Exploration failed</span>`;
  return html`<span class="dash">–</span>`;
}

function StudyList() {
  const { studies, openRename, confirmDelete, studyId } = useStudy();
  return html`<div class="home-list" role="table" aria-label="Your studies">
    <div class="home-list-head" role="row">
      <span role="columnheader">Study</span>
      <span role="columnheader">Progress</span>
      <span role="columnheader">Use case</span>
      <span role="columnheader">Recommendation</span>
      <span role="columnheader">Updated</span>
      <span role="columnheader"><span class="sr-only">Actions</span></span>
    </div>
    ${studies.map((s) => {
      const p = studyProgress(s);
      const open = `#/study/${enc(s.id)}`;
      return html`<div key=${s.id} class=${s.id === studyId ? "home-row is-current" : "home-row"} role="row">
        <div class="home-cell home-cell-name" role="cell">
          <a class="home-name" href=${open}>${s.name}</a>
          ${s.model_name && s.model_name === s.name ? null : html`<span class="home-sub">${s.model_name || "No model yet"}</span>`}
        </div>
        <div class="home-cell home-cell-progress" role="cell" aria-label=${`${p.done} of ${p.total} steps done`}>
          <${StepStrip} study=${s} />
        </div>
        <div class="home-cell home-cell-uc" role="cell">
          <span class="home-label show-mobile">Use case</span>
          ${s.use_case_name || s.use_case ? html`<span title=${s.use_case_name || s.use_case}>${s.use_case_name || s.use_case}</span>` : html`<span class="dash">–</span>`}
        </div>
        <div class="home-cell home-cell-rec" role="cell">
          <span class="home-label show-mobile">Recommendation</span>
          <${StudyRowStatus} s=${s} />
        </div>
        <div class="home-cell home-cell-updated" role="cell"><${RelTime} value=${s.updated_at} /></div>
        <div class="home-cell home-cell-actions" role="cell">
          <${Menu}
            label=${`Actions for ${s.name}`}
            items=${[
              { label: "Open", icon: "arrow-right", href: open },
              { label: "Rename…", icon: "pencil", onClick: () => openRename(s) },
              { divider: true },
              { label: "Delete…", icon: "trash-2", danger: true, onClick: () => confirmDelete(s) },
            ]}
          />
        </div>
      </div>`;
    })}
  </div>`;
}

/** One quiet line: the studies live in a temporary private workspace. */
function SessionNote() {
  const { workspace, idle_minutes: idle } = useSession();
  if (workspace !== "private") return null;
  return html`<p class="session-note">Private session · cleared when you leave${idle ? ` or after ${idle} min idle` : ""}</p>`;
}

export default function HomePage() {
  const { studies, studiesLoading, studiesError, reloadList, openNewStudy } = useStudy();
  const [retrying, setRetrying] = useState(false);
  const has = studies.length > 0;
  const retry = async () => {
    setRetrying(true);
    await reloadList();
    setRetrying(false);
  };
  return html`<${PageHeader}
      title="Studies"
      actions=${has ? html`<${Button} icon="plus" onClick=${() => openNewStudy()}>New study</${Button}>` : null}
    />
    ${studiesError && !has
      ? html`<${Callout}
          kind="error"
          title="The studies could not be loaded"
          class="mb-24"
          actions=${html`<${Button} size="sm" icon="refresh-cw" loading=${retrying} onClick=${retry}>Try again</${Button}>`}
        >${errorMessage(studiesError)}</${Callout}>`
      : null}
    ${studiesLoading && !has
      ? html`<${Loading} label="Loading your studies…" />`
      : has
        ? html`<div class="stack gap-24">
            <${StudyList} />
            <${Hero} />
          </div>`
        : studiesError
          ? html`<${EmptyState} icon="flask-conical" title="No studies to show" />`
          : html`<${Hero} first />`}
    <${SessionNote} />`;
}
