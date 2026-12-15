/**
 * Running explorations: options, live progress, the summary of a finished run and the runs of a scope.
 * Used by the study's Exploration step and by Library › Explorations. Jobs are followed by polling (lib/jobs.js
 * useJob), never by event streams, so a dropped connection cannot freeze the progress.
 *
 * Exports
 *   RunOptions{samples, seed, onSamples, onSeed, defaults, disabled, profile}   Monte Carlo samples and seed
 *   RunAdvanced{profile, samples, seed, onSamples, onSeed, defaults, disabled, defaultsError}
 *                                        the run settings (profile, samples, seed) in a closed "Advanced" disclosure
 *   ProfileLine{profile}                 the design-space profile with a link to change it in Settings
 *   useProfile()                         → "test" | "full" | null (settings, then the server info)
 *   sampleProblem(v), seedProblem(v)     validation texts (null when valid)
 *   ExploreProgress{job, ucs, onCancel, cancelling, startedAt, samples, title}
 *                                        one bar: stage in a few words, points done/total, use case i of n, elapsed, cancel
 *   RunSummary{result, ucs, openHref(uc)}   what a finished job found, per use case
 *   findActiveExploreJob(scenario, ucs?) → Promise<raw job | null>  (re-attach after a reload)
 *   latestResult(study, stored)          the newest finished run of a study's use case (when its result is stored)
 *   useSecondTick(active)
 */
import { html, useEffect, useState } from "../../lib/preact.js";
import { air, errorMessage } from "../../lib/api.js";
import { fmtElapsed, fmtInt, isNum, toDate } from "../../lib/format.js";
import { useApp } from "../../lib/store.js";
import { jobElapsed } from "../../lib/jobs.js";
import { PointName } from "../../lib/airchitec.js";
import { Badge, Button, Details, Field, Icon, InfoTip, NumberInput, Progress, Table, cx, icon } from "../../lib/components.js";
import { profileName, readable, tierLabel, ucName } from "./results_common.js";

// ------------------------------------------------------------------------------------------------ options
export const MAX_SAMPLES = 5000;
const MAX_SEED = 2 ** 31 - 1;

export function sampleProblem(v) {
  if (v === null || v === undefined) return "Enter a number of samples (0 skips the sensitivity analysis).";
  if (!Number.isInteger(v) || v < 0) return "Use a whole number, 0 or more.";
  if (v > MAX_SAMPLES) return `Use at most ${fmtInt(MAX_SAMPLES)} samples.`;
  return null;
}

export function seedProblem(v) {
  if (v === null || v === undefined) return "Enter a seed.";
  if (!Number.isInteger(v) || v < 0 || v > MAX_SEED) return "Use a whole number from 0 to 2,147,483,647.";
  return null;
}

export function useProfile() {
  const { settings, info } = useApp();
  return (settings && settings.dse_profile) || (info && info.airchitec && info.airchitec.profile) || null;
}

export function ProfileLine({ profile }) {
  const quick = profile === "test";
  return html`<div class="xr-profile">
    <span class="xr-profile-name">${profileName(profile)} profile</span>
    <${InfoTip} text=${quick ? "Fewer design points: results in seconds." : "Every value of every design dimension: takes several minutes."} />
    <a class="small xr-profile-link" href="#/settings">Change</a>
  </div>`;
}

export function RunOptions({ samples, seed, onSamples, onSeed, defaults, disabled }) {
  const d = defaults || {};
  const sErr = sampleProblem(samples);
  const seedErr = seedProblem(seed);
  const changed = (isNum(d.samples) && samples !== d.samples) || (isNum(d.seed) && seed !== d.seed);
  return html`<div class="stack gap-12">
    <div class="form-grid xr-options">
      <${Field}
        label=${html`Sensitivity samples<${InfoTip} text="Monte Carlo samples: how often the ranking is re-checked with uncertain values varied. 0 skips it." />`}
        error=${sErr}
      >
        <${NumberInput} value=${samples} onChange=${onSamples} min=${0} max=${MAX_SAMPLES} step=${50} integer disabled=${disabled} />
      </${Field}>
      <${Field} label=${html`Seed<${InfoTip} text="The same seed gives the same samples, so runs can be repeated." />`} error=${seedErr}>
        <${NumberInput} value=${seed} onChange=${onSeed} min=${0} max=${MAX_SEED} step=${1} integer disabled=${disabled} />
      </${Field}>
    </div>
    ${changed && !disabled
      ? html`<div><${Button}
          size="sm"
          variant="ghost"
          icon="rotate-ccw"
          onClick=${() => {
            if (isNum(d.samples)) onSamples(d.samples);
            if (isNum(d.seed)) onSeed(d.seed);
          }}
          title=${`${fmtInt(d.samples)} samples, seed ${d.seed}`}
        >Reset defaults</${Button}></div>`
      : null}
  </div>`;
}

/** The run settings behind a closed "Advanced" disclosure: profile, samples and seed, summarised in its header. */
export function RunAdvanced({ profile, samples, seed, onSamples, onSeed, defaults, disabled, defaultsError }) {
  const invalid = sampleProblem(samples) || seedProblem(seed);
  const meta = [profileName(profile), isNum(samples) ? (samples === 0 ? "no sensitivity" : `${fmtInt(samples)} samples`) : null].filter(Boolean).join(" · ");
  return html`<${Details} summary="Advanced" meta=${meta} open=${!!invalid && samples !== null} class="xr-advanced">
    <div class="stack gap-16">
      <${ProfileLine} profile=${profile} />
      ${defaultsError ? html`<p class="small muted">Engine defaults unavailable: ${errorMessage(defaultsError)}</p>` : null}
      <${RunOptions} samples=${samples} seed=${seed} onSamples=${onSamples} onSeed=${onSeed} defaults=${defaults} disabled=${disabled} />
    </div>
  </${Details}>`;
}

// ------------------------------------------------------------------------------------------------ progress
export function useSecondTick(active) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const t = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [active]);
}

// the engine's stages in a few words, with what their counts count
const STAGES = {
  candidates: { label: "Candidates", noun: "candidates", step: 1 },
  screen: { label: "Screening", noun: "design points", step: 2 },
  sample: { label: "Sampling", noun: "design points", step: 3 },
  operating: { label: "Operating points", noun: "design points", step: 4 },
  samples: { label: "Sensitivity", noun: "samples", step: 5 },
  flips: { label: "Sensitivity", noun: "checks", step: 5 },
  explore: { label: "Exploring", noun: "steps" },
  family: { label: "Platform family", noun: "steps" },
  done: { label: "Finishing", noun: "steps" },
};
const STAGE_COUNT = 5;

function elapsedOf(job, startedAt) {
  const start = toDate(startedAt);
  if (start && job && job.active) return Math.max(0, (Date.now() - start.getTime()) / 1000);
  return jobElapsed(job);
}

/** One bar: a title, the stage in a few words, elapsed time and Cancel. */
export function ExploreProgress({ job, ucs, onCancel, cancelling, startedAt, samples, title, class: cls }) {
  useSecondTick(!!job && job.active);
  if (!job) return null;
  const elapsed = elapsedOf(job, startedAt);
  const params = job.params || {};
  const list = Array.isArray(params.ucs) ? params.ucs : [];
  const ucId = (job.outer && job.outer.item) || (list.length === 1 ? list[0] : null);
  const ucText = ucId ? ucName(ucId, ucs) : list.length ? `${list.length} use cases` : "every use case";
  const sampleCount = isNum(samples) ? samples : isNum(params.samples) ? params.samples : null;
  const st = STAGES[job.stage] || null;
  const head =
    title ||
    (job.status === "queued"
      ? "Waiting to start"
      : job.active
        ? `Exploring ${ucText}`
        : job.status === "done"
          ? "Exploration finished"
          : job.status === "cancelled"
            ? "Exploration cancelled"
            : "Exploration failed");
  const steps = sampleCount === 0 ? STAGE_COUNT - 1 : STAGE_COUNT;
  const stageText =
    job.status === "queued"
      ? "Another exploration runs first"
      : job.active
        ? st
          ? `${st.step ? `Step ${Math.min(st.step, steps)} of ${steps} · ` : ""}${st.label}`
          : job.stageLabel
        : job.status === "done"
          ? `Finished${isNum(elapsed) ? ` in ${fmtElapsed(elapsed)}` : ""}`
          : job.status === "cancelled"
            ? "Finished use cases keep their results"
            : readable(job.error) || "The engine gave no reason";
  const outer = job.active && job.outer && job.outer.count > 1 ? `Use case ${job.outer.index + 1} of ${job.outer.count} · ` : "";
  const counts = job.total !== null && job.done !== null ? `${fmtInt(job.done)} of ${fmtInt(job.total)} ${(st && st.noun) || "steps"}` : null;
  return html`<div class=${cx("xr-progress", `is-${job.status}`, cls)} aria-live="polite">
    <div class="xr-progress-head">
      <span class="xr-progress-icon" aria-hidden="true">
        ${job.active
          ? html`<span class="spinner"></span>`
          : html`<${Icon} name=${job.status === "done" ? icon("circle-check") : job.status === "cancelled" ? icon("circle-slash") : icon("circle-x")} size=${18} />`}
      </span>
      <div class="xr-progress-titles">
        <div class="xr-progress-title">${head}</div>
        <div class="xr-progress-stage">${stageText}</div>
      </div>
      ${isNum(elapsed) && job.active
        ? html`<span class="xr-progress-clock num" aria-label="Elapsed time"><${Icon} name="timer" size=${14} />${fmtElapsed(elapsed)}</span>`
        : null}
      ${job.active && onCancel
        ? html`<${Button} size="sm" variant="secondary" icon="square" loading=${cancelling} onClick=${onCancel}>${cancelling ? "Stopping" : "Cancel"}</${Button}>`
        : null}
    </div>
    ${job.active
      ? html`<${Progress}
          value=${job.status === "queued" ? null : job.fraction}
          indeterminate=${job.status === "queued" || job.fraction === null}
          label=${`${outer}${counts || (job.status === "queued" ? "Queued" : "Preparing")}`}
          showValue=${job.fraction !== null && job.status !== "queued"}
          size="lg"
        />`
      : null}
    ${job.status === "failed" && job.errorDetails
      ? html`<${Details} summary="Technical details"><pre class="code is-wrap">${job.errorDetails}</pre></${Details}>`
      : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ summary
export function RunSummary({ result, ucs, openHref }) {
  const rows = (result && result.ucs) || [];
  if (!rows.length) return null;
  const columns = [
    {
      key: "uc",
      label: "Use case",
      render: (u) => html`<span class="cell-strong">${ucName(u.uc, ucs)}</span>`,
    },
    {
      key: "points",
      label: "Designs",
      align: "right",
      render: (u) => (u.skipped ? null : fmtInt(u.points)),
    },
    { key: "feasible", label: "Feasible", align: "right", render: (u) => (u.skipped ? null : fmtInt(u.feasible)) },
    { key: "front", label: "Pareto front", align: "right", render: (u) => (u.skipped ? null : fmtInt(u.front)) },
    {
      key: "recommended",
      label: "Recommended",
      render: (u) =>
        u.skipped
          ? html`<span class="status status-warning"><${Icon} name="triangle-alert" size=${14} />Not explored</span>
              <div class="small muted xr-wrap">${readable((u.skipped || []).join("; "))}</div>`
          : u.recommended
            ? html`<div class="row row-wrap gap-6">
                <${PointName} n=${u.names && u.names[u.recommended]} id=${u.recommended} />
                ${tierLabel(u.tier) ? html`<${Badge} size="sm" variant="outline">${tierLabel(u.tier)}</${Badge}>` : null}
              </div>
              ${u.feasible === 0 ? html`<span class="status status-warning" data-tip="No design meets every requirement: the least violating one is shown."><${Icon} name="circle-x" size=${14} />None feasible</span>` : null}`
            : null,
    },
    {
      key: "open",
      label: "",
      align: "right",
      render: (u) => {
        const href = !u.skipped && openHref ? openHref(u.uc) : null;
        return href ? html`<${Button} size="sm" href=${href} iconRight="arrow-right">Open</${Button}>` : html`<span></span>`;
      },
    },
  ];
  return html`<${Table} columns=${columns} rows=${rows} rowKey="uc" ariaLabel="Exploration summary" class="xr-wide" />`;
}

// ------------------------------------------------------------------------------------------------ re-attach
export async function findActiveExploreJob(scenario, ucs) {
  try {
    const jobs = await air.get("/api/jobs");
    const want = ucs && ucs.length ? new Set(ucs) : null;
    return (
      (jobs || []).find((j) => {
        if (j.kind !== "explore" || !["queued", "running"].includes(j.status)) return false;
        const p = j.params || {};
        if ((p.scenario || "base") !== scenario) return false;
        if (!want) return true;
        return Array.isArray(p.ucs) && p.ucs.some((u) => want.has(u));
      }) || null
    );
  } catch {
    return null;
  }
}

/**
 * The newest finished run of the study's use case whose result the engine still stores. A later run that was cancelled
 * or failed does not remove it, so its results stay available.
 */
export function latestResult(study, stored) {
  if (!stored || !study) return null;
  // only runs made since the model was attached (as it is now) count
  const since = study.attach && study.attach.at ? Date.parse(study.attach.at) : NaN;
  const runs = [study.exploration, ...(study.exploration_history || [])].filter(Boolean);
  return (
    runs.find(
      (r) =>
        r.status === "done" &&
        (!r.use_case || r.use_case === study.use_case) &&
        (Number.isNaN(since) || !r.started_at || Date.parse(r.started_at) >= since),
    ) || null
  );
}
