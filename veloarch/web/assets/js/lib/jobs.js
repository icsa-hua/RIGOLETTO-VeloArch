/**
 * Background jobs: VeloArch jobs (model analysis, attaching a model to a use case) and exploration-engine jobs
 * (exploration, platform family).
 * Both kinds are polled (no event streams), normalised into one shape, and shown with the same components.
 *
 * Exports
 *   normalizeJob(raw, source)   raw job of GET /api/jobs/{id} (source "velo") or /airchitec/api/jobs/{id} ("air") →
 *       {source, id, kind, title, status, active, terminal, stage, stageLabel, message, done, total, fraction (0..1 |
 *        null), outer ({index, count, label, item} | null: the use case being explored), scenario, error (plain
 *        sentence), errorDetails (full text, e.g. a traceback), result, params, elapsed_s, observedAt, raw}
 *   jobElapsed(job)             seconds since the job started (ticks locally between polls; null when unknown)
 *   jobHref(job)                the page that shows the job's work or result (a study's step when the job belongs to
 *                               a study: its params.scenario / result.study is the study id)
 *   cancelJob(source, id)       POST …/jobs/{id}/cancel
 *   useJob(source, id, {interval = 700, onDone(job), onFail(job)}) → {job, error, loading, cancel(), cancelling}
 *       polls until done/failed/cancelled; onDone / onFail fire once; registers the job with the top-bar indicator
 *   JobProgress{job, onCancel, cancelling, title}   stage, elapsed time, determinate bar when done/total are known,
 *       the use-case level for multi-use-case explorations, Cancel button, plain error when it failed
 *   JobsProvider, JobsCtx, useJobs() → {jobs, active, refresh(), track(source, id), open, setOpen}
 *       polls GET /api/jobs and /airchitec/api/jobs every 3 s, only while a job runs or the popover is open
 *   JobsIndicator               top-bar button (spinner + count while jobs run) with a popover listing recent jobs
 *   VELO_STAGES, AIR_STAGES     stage labels
 */
import { createContext, html, useCallback, useContext, useEffect, useRef, useState } from "./preact.js";
import { air, errorMessage, velo } from "./api.js";
import { fmtElapsed, fmtInt } from "./format.js";
import { useApp } from "./store.js";
import { Button, Callout, Icon, IconButton, Popover, Progress, cx, icon, toast } from "./components.js";
import { useStudy } from "./study.js";

const POLL_MS = 3000;
const PENDING_TTL_MS = 30000;

export const VELO_STAGES = {
  queued: "Waiting to start",
  starting: "Starting",
  loading: "Loading the model",
  analysing: "Analysing the model",
  analyzing: "Analysing the model",
  saving: "Saving the results",
  exporting: "Exporting the ONNX model",
  validating: "Checking the package",
  importing: "Adding the model to the study data",
  assigning: "Assigning to the use case",
  done: "Finished",
};

export const AIR_STAGES = {
  candidates: "Evaluating candidate accelerators",
  screen: "Screening the design dimensions",
  sample: "Sampling the design space",
  operating: "Choosing operating points",
  samples: "Sensitivity: sampling uncertain values",
  flips: "Sensitivity: changing one value at a time",
  explore: "Exploring the use case",
  family: "Computing the platform family",
  done: "Finishing",
};

const STATUS_TEXT = { queued: "Waiting to start", running: "Running", done: "Finished", failed: "Failed", cancelled: "Cancelled" };
const TERMINAL = new Set(["done", "failed", "cancelled"]);
const firstSeen = new Map();
const finishedSeen = new Map();

const capitalise = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** AIrchitec job errors are "Type: message\nTraceback…": keep the message, drop the exception type. */
function splitError(error) {
  const text = String(error || "").trim();
  if (!text) return { error: null, errorDetails: null };
  const first = text.split("\n").find((l) => l.trim()) || text;
  const message = first.replace(/^[A-Za-z_][\w.]*(Error|Exception|Exit|Cancelled|Interrupt)\s*:\s*/, "").trim();
  return { error: message || first, errorDetails: text.includes("\n") ? text : null };
}

function airTitle(raw) {
  const p = raw.params || {};
  if (raw.kind === "family") return p.name ? `Platform family “${p.name}”` : "Platform family";
  if (raw.kind === "explore") {
    const ucs = Array.isArray(p.ucs) && p.ucs.length ? p.ucs : null;
    if (!ucs) return "Exploration of every use case";
    return ucs.length <= 2 ? `Exploration of ${ucs.join(", ")}` : `Exploration of ${ucs.length} use cases`;
  }
  return capitalise(raw.kind || "Job");
}

function veloTitle(raw) {
  if (raw.title) return raw.title;
  if (raw.kind === "analyze") return "Model analysis";
  if (raw.kind === "attach") return "Attach model";
  if (raw.kind === "handoff") return "Model package";
  return capitalise(raw.kind || "Job");
}

export function normalizeJob(raw, source) {
  if (!raw || typeof raw !== "object") return null;
  const status = raw.status || "queued";
  const progress = raw.progress || {};
  const terminal = TERMINAL.has(status);
  const now = Date.now();
  const key = `${source}:${raw.id}`;
  if (!firstSeen.has(key)) firstSeen.set(key, terminal ? null : now);
  if (terminal && !finishedSeen.has(key)) finishedSeen.set(key, now);
  const stage = progress.stage || (status === "queued" ? "queued" : null);
  const labels = source === "air" ? AIR_STAGES : VELO_STAGES;
  const done = typeof progress.done === "number" ? progress.done : null;
  const total = typeof progress.total === "number" && progress.total > 0 ? progress.total : null;
  let outer = null;
  if (source === "air" && typeof progress.n_ucs === "number" && progress.n_ucs > 0 && progress.uc) {
    const index = typeof progress.uc_index === "number" ? progress.uc_index : 0;
    outer = { index, count: progress.n_ucs, item: progress.uc, label: `Use case ${index + 1} of ${progress.n_ucs}` };
  }
  let elapsed = typeof raw.elapsed_s === "number" ? raw.elapsed_s : null;
  if (elapsed === null && source === "air") {
    const start = firstSeen.get(key);
    if (start) elapsed = ((terminal ? finishedSeen.get(key) : now) - start) / 1000;
  }
  const { error, errorDetails } = source === "air" ? splitError(raw.error) : { error: raw.error || null, errorDetails: raw.trace || null };
  return {
    source,
    id: raw.id,
    kind: raw.kind,
    title: source === "air" ? airTitle(raw) : veloTitle(raw),
    status,
    active: !terminal,
    terminal,
    stage,
    stageLabel: (stage && (labels[stage] || capitalise(String(stage).replace(/_/g, " ")))) || STATUS_TEXT[status] || status,
    message: progress.message || null,
    done,
    total,
    fraction: total !== null && done !== null ? Math.min(1, Math.max(0, done / total)) : null,
    outer,
    scenario: (raw.params && (raw.params.scenario || raw.params.study_id)) || (raw.result && raw.result.scenario) || null,
    error,
    errorDetails,
    result: raw.result ?? null,
    params: raw.params || null,
    created_at: raw.created_at || null,
    elapsed_s: elapsed,
    observedAt: now,
    raw,
  };
}

export function jobElapsed(job) {
  if (!job || job.elapsed_s === null || job.elapsed_s === undefined) return null;
  return job.active ? job.elapsed_s + (Date.now() - job.observedAt) / 1000 : job.elapsed_s;
}

const enc = encodeURIComponent;
const isStudyId = (id) => typeof id === "string" && /^st-/.test(id);

export function jobHref(job) {
  if (!job) return "#/";
  const r = job.result || {};
  const p = job.params || {};
  if (job.source === "velo") {
    if (job.kind === "attach") {
      const id = (r.study && r.study.id) || p.study_id || p.study || null;
      return id ? `#/study/${enc(id)}/usecase` : "#/";
    }
    if (job.kind === "analyze") return r.model && r.model.id ? `#/library/models/${enc(r.model.id)}` : "#/library/models";
    if (job.kind === "handoff") return "#/library/models";
    return "#/";
  }
  if (job.kind === "family") {
    const name = r && typeof r === "object" && r.name ? r.name : p.name;
    return job.status === "done" && name ? `#/library/across/families/${enc(name)}` : "#/library/across/families";
  }
  const ucs = p.ucs || [];
  if (isStudyId(job.scenario)) {
    return `#/study/${enc(job.scenario)}/${job.status === "done" ? "results/recommendation" : "explore"}`;
  }
  if (job.status === "done" && ucs.length === 1) return `#/library/explorations/${enc(ucs[0])}/recommendation`;
  return "#/library/explorations";
}

const jobPath = (id) => `/api/jobs/${encodeURIComponent(id)}`;

export function cancelJob(source, id) {
  return source === "air" ? air.post(`${jobPath(id)}/cancel`) : velo.post(`${jobPath(id)}/cancel`);
}

export function useJob(source, id, { interval = 700, onDone, onFail } = {}) {
  const [state, setState] = useState({ job: null, error: null });
  const [cancelling, setCancelling] = useState(false);
  const jobs = useContext(JobsCtx);
  const callbacks = useRef({ onDone, onFail });
  callbacks.current = { onDone, onFail };

  useEffect(() => {
    setState({ job: null, error: null });
    setCancelling(false);
    if (!id) return undefined;
    let alive = true;
    let timer = 0;
    let failures = 0;
    let reported = false;
    if (jobs) jobs.track(source, id);
    const poll = async () => {
      try {
        const raw = await (source === "air" ? air.get(jobPath(id)) : velo.get(jobPath(id)));
        if (!alive) return;
        failures = 0;
        const job = normalizeJob(raw, source);
        setState({ job, error: null });
        if (job.terminal) {
          if (!reported) {
            reported = true;
            if (job.status === "done") callbacks.current.onDone && callbacks.current.onDone(job);
            else callbacks.current.onFail && callbacks.current.onFail(job);
            if (jobs) jobs.refresh();
          }
          return;
        }
      } catch (err) {
        if (!alive) return;
        if (err.status === 404) {
          setState((s) => ({
            job: s.job,
            error: new Error("The server no longer knows this job; it may have been restarted. Start the job again."),
          }));
          return;
        }
        failures += 1;
        if (failures >= 3) setState((s) => ({ job: s.job, error: err }));
      }
      timer = window.setTimeout(poll, failures ? Math.min(8000, interval * 2 ** failures) : interval);
    };
    poll();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [source, id]);

  const cancel = useCallback(async () => {
    if (!id) return;
    setCancelling(true);
    try {
      await cancelJob(source, id);
    } catch (err) {
      setCancelling(false);
      toast(errorMessage(err), { kind: "error", title: "Could not cancel the job" });
    }
  }, [source, id]);

  return {
    job: state.job,
    error: state.error,
    loading: !!id && !state.job && !state.error,
    cancel,
    cancelling: cancelling && !!state.job && state.job.active,
  };
}

function useSecondTick(active) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const t = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [active]);
}

const STATUS_ICON = { done: icon("circle-check"), failed: icon("circle-x"), cancelled: icon("circle-slash") };

export function JobProgress({ job, onCancel, cancelling, title, class: cls }) {
  useSecondTick(!!job && job.active);
  if (!job) return null;
  const elapsed = jobElapsed(job);
  const stageText =
    job.status === "done"
      ? `Finished${elapsed !== null ? ` in ${fmtElapsed(elapsed)}` : ""}`
      : job.status === "failed"
        ? "Failed"
        : job.status === "cancelled"
          ? "Cancelled"
          : job.message || job.stageLabel;
  const countText = job.total !== null && job.done !== null ? `${fmtInt(job.done)} of ${fmtInt(job.total)}` : job.active ? job.stageLabel : null;
  return html`<div class=${cx("job-progress", job.status === "failed" && "is-failed", cls)} aria-live="polite">
    <div class="job-head">
      ${job.active
        ? html`<span class="spinner" aria-hidden="true"></span>`
        : html`<${Icon} name=${STATUS_ICON[job.status] || STATUS_ICON.done} />`}
      <div class="job-titles">
        <div class="job-title">${title || job.title}</div>
        <div class="job-stage">${stageText}</div>
      </div>
      ${elapsed !== null && job.status === "running" ? html`<span class="job-elapsed" aria-label="Elapsed time">${fmtElapsed(elapsed)}</span>` : null}
      ${job.active && onCancel
        ? html`<${Button} size="sm" variant="secondary" loading=${cancelling} onClick=${onCancel}>${cancelling ? "Cancelling" : "Cancel"}</${Button}>`
        : null}
    </div>
    ${job.active && job.outer && job.outer.count > 1 && job.total !== job.outer.count
      ? html`<div class="stack gap-6">
          <div class="job-outer"><span>${job.outer.label}</span><span class="truncate">${job.outer.item}</span></div>
          <${Progress} value=${job.outer.index} max=${job.outer.count} showValue=${false} label="" />
        </div>`
      : null}
    ${job.active
      ? html`<${Progress}
          value=${job.fraction}
          indeterminate=${job.fraction === null}
          label=${job.fraction !== null ? `${job.stageLabel} · ${countText}` : null}
          showValue=${job.fraction !== null}
        />`
      : null}
    ${job.status === "failed"
      ? html`<${Callout} kind="error" title="The job failed">
          <p>${job.error || "No reason was given."}</p>
          ${job.errorDetails
            ? html`<details class="details"><summary>Details</summary><pre class="code is-wrap">${job.errorDetails}</pre></details>`
            : null}
        </${Callout}>`
      : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ global job list
export const JobsCtx = createContext(null);
export const useJobs = () => useContext(JobsCtx);

const createdOrder = (job) => {
  const t = job.created_at ? Date.parse(job.created_at) : NaN;
  if (!Number.isNaN(t)) return t;
  return firstSeen.get(`${job.source}:${job.id}`) || finishedSeen.get(`${job.source}:${job.id}`) || 0;
};

export function JobsProvider({ children }) {
  const { airAvailable, ready } = useApp();
  const [veloJobs, setVeloJobs] = useState([]);
  const [airJobs, setAirJobs] = useState([]);
  const [open, setOpenState] = useState(false);
  const [wake, setWake] = useState(0);
  const openRef = useRef(false);
  const pending = useRef(new Map());

  const refresh = useCallback(() => setWake((w) => w + 1), []);
  const track = useCallback((source, id) => {
    pending.current.set(`${source}:${id}`, Date.now());
    setWake((w) => w + 1);
  }, []);
  const setOpen = useCallback((value) => {
    openRef.current = value;
    setOpenState(value);
    if (value) setWake((w) => w + 1);
  }, []);

  useEffect(() => {
    if (!ready) return undefined;
    let alive = true;
    let timer = 0;
    const load = async () => {
      const [v, a] = await Promise.all([
        velo.get("/api/jobs").catch(() => null),
        airAvailable ? air.get("/api/jobs").catch(() => null) : Promise.resolve([]),
      ]);
      if (!alive) return;
      const vj = Array.isArray(v) ? v.map((j) => normalizeJob(j, "velo")).filter(Boolean) : null;
      const aj = Array.isArray(a) ? a.map((j) => normalizeJob(j, "air")).filter(Boolean) : null;
      if (vj) setVeloJobs(vj);
      if (aj) setAirJobs(aj);
      const all = [...(vj || []), ...(aj || [])];
      const now = Date.now();
      for (const [key, since] of pending.current) {
        const job = all.find((j) => `${j.source}:${j.id}` === key);
        if ((job && job.terminal) || (!job && now - since > PENDING_TTL_MS)) pending.current.delete(key);
      }
      if (all.some((j) => j.active) || pending.current.size || openRef.current) timer = window.setTimeout(load, POLL_MS);
    };
    load();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [ready, airAvailable, wake]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const jobs = [...veloJobs, ...airJobs].sort((x, y) => Number(y.active) - Number(x.active) || createdOrder(y) - createdOrder(x));
  const value = { jobs, active: jobs.filter((j) => j.active), refresh, track, open, setOpen };
  return html`<${JobsCtx.Provider} value=${value}>${children}</${JobsCtx.Provider}>`;
}

function JobRow({ job, onNavigate, scopeName }) {
  useSecondTick(job.active);
  const elapsed = jobElapsed(job);
  const meta = job.active ? job.message || job.stageLabel : STATUS_TEXT[job.status] || job.status;
  const scope = scopeName(job.scenario);
  return html`<a class="job-row" href=${jobHref(job)} onClick=${onNavigate}>
    ${job.active ? html`<span class="spinner" aria-hidden="true"></span>` : html`<${Icon} name=${STATUS_ICON[job.status] || STATUS_ICON.done} />`}
    <span class="job-row-body">
      <span class="job-row-title">${job.title}</span>
      <span class="job-row-meta">
        <span>${meta}${scope ? ` · ${scope}` : ""}</span>
        ${elapsed !== null && job.status === "running" ? html`<span class="num">${fmtElapsed(elapsed)}</span>` : null}
      </span>
      ${job.active ? html`<${Progress} value=${job.fraction} indeterminate=${job.fraction === null} showValue=${false} />` : null}
    </span>
  </a>`;
}

export function JobsIndicator() {
  const ctx = useJobs();
  const studyCtx = useStudy();
  const anchor = useRef(null);
  if (!ctx) return null;
  // a job's data set in words: the study's name, "Base data", or the data set's own name
  const scopeName = (scenario) => {
    if (!scenario) return null;
    if (scenario === "base") return "Base data";
    const st = studyCtx && (studyCtx.studies || []).find((x) => x.id === scenario || x.scenario === scenario);
    return st ? st.name : isStudyId(scenario) ? "a deleted study" : scenario;
  };
  const active = ctx.active.length;
  const close = (refocus) => {
    ctx.setOpen(false);
    if (refocus && anchor.current) {
      const btn = anchor.current.querySelector("button");
      if (btn) btn.focus({ preventScroll: true });
    }
  };
  const label = active ? `${active} ${active === 1 ? "job" : "jobs"} running` : "Jobs";
  const shown = ctx.jobs.slice(0, 8);
  return html`<span ref=${anchor} class="jobs-anchor">
      ${active
        ? html`<${Button}
            variant="ghost"
            class="jobs-button"
            ariaLabel=${label}
            title=${label}
            aria-haspopup="dialog"
            aria-expanded=${ctx.open ? "true" : "false"}
            onClick=${() => ctx.setOpen(!ctx.open)}
          ><span class="spinner" style="width:14px;height:14px" aria-hidden="true"></span><span class="jobs-count">${active}</span></${Button}>`
        : html`<${IconButton}
            icon="activity"
            label="Jobs"
            aria-haspopup="dialog"
            aria-expanded=${ctx.open ? "true" : "false"}
            onClick=${() => ctx.setOpen(!ctx.open)}
          />`}
    </span>
    <${Popover} open=${ctx.open} anchor=${anchor} onClose=${close} align="end" class="jobs-pop" role="dialog" ariaLabel="Jobs">
      <div class="jobs-pop-head">
        <span>Jobs</span>
        <span class="muted small">${active ? `${active} running` : "Nothing running"}</span>
      </div>
      ${shown.length
        ? html`<div class="jobs-list">${shown.map((job) => html`<${JobRow} key=${`${job.source}:${job.id}`} job=${job} scopeName=${scopeName} onNavigate=${() => close(false)} />`)}</div>`
        : html`<div class="empty is-bare is-compact">
            <div class="empty-icon" aria-hidden="true"><${Icon} name="activity" size=${18} /></div>
            <p class="empty-desc">Analyses, attachments and explorations you start appear here while they run.</p>
          </div>`}
      <div class="jobs-pop-foot">Jobs run on the server: they continue when you leave the page.</div>
    </${Popover}>`;
}
