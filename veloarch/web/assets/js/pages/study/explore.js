/**
 * Study step 4 · Exploration (#/study/:id/explore): one card with a one-line summary of what runs (use case, the
 * study's model next to the use case's other workloads, profile) and "Run exploration"; while it runs the same card
 * shows one progress bar (polled; re-attached after a reload) with Cancel; when done it names the recommendation and
 * opens the results. Secondary content sits in closed disclosures: the workloads explored together, Advanced (profile,
 * Monte Carlo samples, seed) and the study's previous runs. When a run finishes while the page is open, the app
 * moves on to Results with a toast. Above the run, the optional "Your IP": the visitor's own IP cards in the study's
 * data, explored with the generic ones (pages/dse/own_ip.js).
 */
import { html, useEffect, useRef, useState } from "../../lib/preact.js";
import { navigate } from "../../lib/router.js";
import { air, errorMessage, useApi, velo } from "../../lib/api.js";
import { fmtInt, fmtNum, fmtTime, isNum } from "../../lib/format.js";
import { useApp, useScenario } from "../../lib/store.js";
import { useJob } from "../../lib/jobs.js";
import { AirInstallHelp, PointName, pointName } from "../../lib/airchitec.js";
import { StepFooter, stepHref, useStudy } from "../../lib/study.js";
import {
  Badge,
  Button,
  Callout,
  Details,
  EmptyState,
  ErrorPanel,
  Icon,
  InfoTip,
  Loading,
  PageHeader,
  RelTime,
  Table,
  confirm,
  icon,
  toast,
} from "../../lib/components.js";
import { STATUS_ICON, cached, humanize, invalidate, profileName, readable, useDefaults, useRunsList } from "../dse/results_common.js";
import { YourIP } from "../dse/own_ip.js";
import { ExploreProgress, RunAdvanced, findActiveExploreJob, latestResult, sampleProblem, seedProblem, useProfile } from "../dse/results_run.js";

const enc = encodeURIComponent;
const ACTIVE = new Set(["queued", "running"]);

// ------------------------------------------------------------------------------------------------ data
function useUseCaseDetail(study) {
  const sc = useScenario();
  const rev = sc ? sc.rev : 0;
  const uc = study.use_case;
  const scenario = study.scenario;
  const attachAt = study.attach && study.attach.at;
  return useApi(
    () =>
      uc && scenario
        ? Promise.all([
            cached(`${scenario}|uc|${uc}|${attachAt}|${rev}`, () => air.get(`/api/ucs/${enc(uc)}`, { query: { scenario } }), 30000),
            cached(`${scenario}|workloads|${attachAt}|${rev}`, () => air.get("/api/workloads", { query: { scenario } }), 30000),
          ]).then(([detail, workloads]) => ({ detail, workloads }))
        : Promise.resolve(null),
    [uc, scenario, attachAt, rev],
  );
}

const valueOf = (q) => (q && typeof q === "object" ? q.value : q);

// ------------------------------------------------------------------------------------------------ what is explored
function Workloads({ study, data }) {
  const detail = data && data.detail;
  const names = new Map(((data && data.workloads) || []).map((w) => [w.id, w.name]));
  const own = study.workload_id || (study.attach && study.attach.workload_id);
  const rows = ((detail && detail.workloads) || []).map((w) => ({
    id: w.ref,
    name: names.get(w.ref) || humanize(w.ref),
    own: w.ref === own,
    role: w.role,
    layers: w.layers || 0,
    items: w.work_items || 0,
    rate: valueOf(w.rate),
    deadline: valueOf(w.deadline),
  }));
  rows.sort((a, b) => Number(b.own) - Number(a.own));
  const replaced = ((study.attach && study.attach.replaced) || []).map((id) => names.get(id) || humanize(id));
  const columns = [
    {
      key: "name",
      label: "Workload",
      render: (w) => html`<div class="stack gap-2 xr-wl-cell">
        <span class="row row-wrap gap-6">
          <span class="cell-strong">${w.own ? study.model_name || w.name : w.name}</span>
          ${w.own ? html`<${Badge} size="sm" variant="solid">Your model</${Badge}>` : null}
        </span>
        <span class="small muted">${w.layers ? `AI model · ${fmtInt(w.layers)} layers` : w.items ? `Other work · ${fmtInt(w.items)} ${w.items === 1 ? "task" : "tasks"}` : "Other work"}</span>
      </div>`,
    },
    { key: "role", label: "Role", render: (w) => humanize(w.role) },
    { key: "rate", label: "Rate", align: "right", render: (w) => (isNum(w.rate) ? `${fmtNum(w.rate, 3)}/s` : null) },
    { key: "deadline", label: "Deadline", align: "right", render: (w) => (isNum(w.deadline) ? fmtTime(w.deadline / 1000) : null) },
  ];
  return html`<div class="stack gap-8">
    <${Table} columns=${columns} rows=${rows} rowKey="id" rowClass=${(w) => (w.own ? "is-selected" : null)} empty="The use case has no workloads." ariaLabel="Workloads explored together" />
    ${replaced.length
      ? html`<p class="small muted">Replaced by your model: ${replaced.join(", ")}<${InfoTip} text="They stay in the base data and in other studies." /></p>`
      : null}
  </div>`;
}

function WorkloadsDetails({ study, uc }) {
  const n = ((uc.data && uc.data.detail && uc.data.detail.workloads) || []).length;
  return html`<${Details} summary="Workloads explored together" meta=${n ? `${n}` : null}>
    ${uc.error && !uc.data
      ? html`<${ErrorPanel} title="The use case could not be read" error=${uc.error} onRetry=${uc.reload} />`
      : !uc.data
        ? html`<${Loading} label="Reading the use case…" minHeight=${80} />`
        : html`<${Workloads} study=${study} data=${uc.data} />`}
  </${Details}>`;
}

/** "SimpleCLF + 3 other workloads · 30/s, deadline 40 ms" */
function summaryLine(study, uc) {
  const d = uc.data && uc.data.detail;
  const id = study.workload_id || (study.attach && study.attach.workload_id);
  const list = (d && d.workloads) || [];
  const own = list.find((w) => w.ref === id);
  const others = list.filter((w) => w.ref !== id).length;
  const rate = isNum(study.rate) ? study.rate : valueOf(own && own.rate);
  const deadline = isNum(study.deadline_ms) ? study.deadline_ms : valueOf(own && own.deadline);
  return [
    `${study.model_name || "Your model"}${d ? (others ? ` + ${others} other ${others === 1 ? "workload" : "workloads"}` : " alone") : ""}`,
    [isNum(rate) ? `${fmtNum(rate, 3)}/s` : null, isNum(deadline) ? `deadline ${fmtTime(deadline / 1000)}` : null].filter(Boolean).join(", ") || null,
  ]
    .filter(Boolean)
    .join(" · ");
}

// ------------------------------------------------------------------------------------------------ previous runs
function PreviousRuns({ study, activeId, stored }) {
  const all = [study.exploration, ...(study.exploration_history || [])].filter((r) => r && r.job_id);
  const runs = all.filter((r) => r.job_id !== activeId);
  if (!runs.length || (runs.length === 1 && runs[0].status === "done" && !activeId)) return null;
  const latest = latestResult(study, stored);
  const latestDone = latest ? runs.find((r) => r.job_id === latest.job_id) : null;
  const ucChanged = runs.some((r) => r.use_case && r.use_case !== study.use_case);
  const columns = [
    {
      key: "status",
      label: "Status",
      render: (r) => html`<span class=${r.status === "failed" ? "status status-warning" : "status"}>
        <${Icon} name=${STATUS_ICON[r.status] || STATUS_ICON.done} size=${14} />${r.status === "done" ? "Finished" : humanize(r.status)}
      </span>`,
    },
    { key: "started", label: "Started", render: (r) => (r.started_at ? html`<${RelTime} value=${r.started_at} />` : null) },
    ...(ucChanged ? [{ key: "uc", label: "Use case", render: (r) => r.use_case }] : []),
    {
      key: "samples",
      label: "Samples",
      align: "right",
      title: "Monte Carlo samples (seed in the tooltip)",
      render: (r) => html`<span data-tip=${isNum(r.seed) ? `Seed ${r.seed}` : "Default seed"}>${isNum(r.samples) ? (r.samples === 0 ? "None" : fmtInt(r.samples)) : "Default"}</span>`,
    },
    {
      key: "result",
      label: "Result",
      render: (r) =>
        r.status === "done" && r.recommended
          ? html`<${PointName} n=${r.recommended} id=${r.recommended.point_id} />`
          : r.error
            ? html`<span class="small xr-wrap">${readable(r.error)}</span>`
            : html`<span class="muted">${r.status === "cancelled" ? "No result" : ""}</span>`,
    },
    {
      key: "open",
      label: "",
      align: "right",
      render: (r) =>
        r === latestDone && stored
          ? html`<${Button} size="sm" variant="ghost" href=${stepHref(study.id, "results")} iconRight="arrow-right">Results</${Button}>`
          : r.status === "done"
            ? html`<span class="small muted" data-tip="The engine keeps the newest result of each use case.">Replaced</span>`
            : html`<span></span>`,
    },
  ];
  return html`<${Details} summary="Previous runs" meta=${`${runs.length}`}>
    <${Table} columns=${columns} rows=${runs} rowKey="job_id" ariaLabel="Previous runs" class="xr-wide" />
  </${Details}>`;
}

// ------------------------------------------------------------------------------------------------ page
export default function StudyExplore() {
  const { study, refresh } = useStudy();
  const { airAvailable } = useApp();
  const profile = useProfile();
  const defaults = useDefaults();
  const uc = useUseCaseDetail(study || {});
  const runsList = useRunsList(study && study.scenario);
  const stored = !!(study && (runsList.data || []).some((r) => r.uc === study.use_case));
  const [samples, setSamples] = useState(null);
  const [seed, setSeed] = useState(null);
  const [touched, setTouched] = useState(false);
  const [jobId, setJobId] = useState(null);
  const [startedAt, setStartedAt] = useState(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(null);
  const startedHere = useRef(false);
  const sawActive = useRef(false);

  // the engine's defaults fill the fields until the user changes them
  useEffect(() => {
    const d = defaults.data;
    if (!d || touched) return;
    if (isNum(d.samples)) setSamples(d.samples);
    if (isNum(d.seed)) setSeed(d.seed);
  }, [defaults.data]);

  // follow a run of this study that is queued or running (after a reload too)
  const exploration = (study && study.exploration) || null;
  useEffect(() => {
    if (!study || jobId) return;
    if (exploration && ACTIVE.has(exploration.status) && exploration.job_id) {
      setJobId(exploration.job_id);
      setStartedAt(exploration.started_at);
      return;
    }
    if (!airAvailable || !study.scenario) return;
    let alive = true;
    findActiveExploreJob(study.scenario, study.use_case ? [study.use_case] : null).then((j) => {
      if (alive && j) setJobId(j.id);
    });
    return () => {
      alive = false;
    };
  }, [study && study.id, exploration && exploration.job_id, exploration && exploration.status]);

  const followed = useJob("air", jobId, {
    onDone: (job) => {
      invalidate(`${study.scenario}|`);
      runsList.reload();
      refresh();
      if (startedHere.current || sawActive.current) {
        const u = ((job.result && job.result.ucs) || []).find((x) => x.uc === study.use_case);
        toast.success(u && u.recommended ? `${fmtInt(u.points)} designs explored.` : "The results are ready.", { title: "Exploration finished" });
        navigate(stepHref(study.id, "results"));
      }
    },
    onFail: (job) => {
      refresh();
      if (job.status === "cancelled") toast("The exploration was cancelled.");
    },
  });
  const job = followed.job;
  if (job && job.active) sawActive.current = true;
  const progressRef = useRef(null);
  const scrolledFor = useRef(null);
  useEffect(() => {
    if (!job || !job.active || !startedHere.current || scrolledFor.current === jobId || !progressRef.current) return;
    scrolledFor.current = jobId;
    progressRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [job && job.active, jobId]);
  const running = !!(job && job.active) || starting;

  if (!study) return null;
  const attached = study.attach && study.attach.status === "done";

  const start = async () => {
    setStartError(null);
    setStarting(true);
    try {
      const r = await velo.post(`/api/studies/${enc(study.id)}/explore`, { samples, seed });
      startedHere.current = true;
      sawActive.current = false;
      setStartedAt(new Date().toISOString());
      setJobId(r.job_id);
      refresh();
    } catch (err) {
      setStartError(err);
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    const ok = await confirm({
      title: "Stop the exploration?",
      message: "The exploration stops at its next step and this run gives no result. The previous result, if any, is kept.",
      confirmLabel: "Stop exploration",
      danger: true,
    });
    if (ok) followed.cancel();
  };

  const invalid = sampleProblem(samples) || seedProblem(seed);
  const header = html`<${PageHeader} title="Exploration" />`;

  if (!airAvailable) {
    return html`${header}
      <${EmptyState} icon="puzzle" title="Exploration not installed">
        <div class="mt-24 xr-install"><${AirInstallHelp} /></div>
      </${EmptyState}>
      <${StepFooter} study=${study} step="explore" />`;
  }

  if (!attached) {
    return html`${header}
      <${EmptyState}
        icon="target"
        title="Attach your model first"
        description="Choose a use case in step 3."
        action=${html`<${Button} variant="primary" icon="arrow-left" href=${stepHref(study.id, "usecase")}>Go to use case</${Button}>`}
      />
      <${StepFooter} study=${study} step="explore" />`;
  }

  const lastDone = !running ? latestResult(study, stored) : null;
  const lostJob = followed.error && jobId;
  const ucLabel = study.use_case_name || study.use_case;
  const showJob = job && (job.active || job.status === "failed" || job.status === "cancelled");
  const runButton = (primary, label) => html`<${Button}
    variant=${primary ? "primary" : "secondary"}
    icon=${primary || !lastDone ? icon("play") : icon("refresh-cw")}
    loading=${starting}
    disabled=${running || !!invalid || samples === null}
    title=${invalid && samples !== null ? invalid : null}
    onClick=${start}
  >${label}</${Button}>`;

  let card;
  if (showJob) {
    card = html`<div ref=${progressRef} class="xr-anchor"></div>
      <${ExploreProgress}
        job=${job}
        ucs=${study.use_case ? [{ id: study.use_case, name: ucLabel }] : []}
        onCancel=${cancel}
        cancelling=${followed.cancelling}
        startedAt=${startedAt || (exploration && exploration.started_at)}
        samples=${isNum(samples) ? samples : null}
        class="xr-progress-bare"
      />
      ${!job.active
        ? html`<div class="xr-run-actions">
            ${lastDone ? html`<${Button} href=${stepHref(study.id, "results")} iconRight="arrow-right">Open results</${Button}>` : null}
            ${runButton(!lastDone, "Try again")}
          </div>`
        : null}`;
  } else if (jobId && !job && !lostJob) {
    card = html`<${Loading} label="Connecting to the running exploration…" minHeight=${64} />`;
  } else if (lastDone) {
    card = html`<div class="xr-run">
      <span class="xr-run-icon" aria-hidden="true"><${Icon} name="circle-check" size=${20} /></span>
      <div class="xr-run-text">
        ${lastDone.recommended ? html`<div class="xr-eyebrow">Recommended architecture</div>` : null}
        <div class="xr-run-title">${lastDone.recommended
          ? html`<span data-tip=${pointName(lastDone.recommended, lastDone.recommended.point_id)}>${lastDone.recommended.name || lastDone.recommended.point_id}</span>`
          : "Exploration finished"}</div>
        <div class="xr-run-meta">Explored ${lastDone.finished_at ? html`<${RelTime} value=${lastDone.finished_at} />` : "earlier"}</div>
      </div>
      <div class="xr-run-actions">
        ${runButton(false, "Run again")}
      </div>
    </div>`;
  } else {
    card = html`<div class="xr-run">
      <span class="xr-run-icon" aria-hidden="true"><${Icon} name="play" size=${20} /></span>
      <div class="xr-run-text">
        <div class="xr-run-title">Explore ${ucLabel}</div>
        <div class="xr-run-meta">${summaryLine(study, uc)} · ${profileName(profile || (defaults.data && defaults.data.profile))} profile</div>
      </div>
      <div class="xr-run-actions">${runButton(true, "Run exploration")}</div>
    </div>`;
  }

  // at most one callout: a run that did not start, a run that cannot be followed, or settings that changed
  const callout = startError
    ? html`<${Callout} kind="error" title=${`Not started: ${errorMessage(startError)}`} />`
    : lostJob
      ? html`<${Callout} kind="warning" title=${`Lost track of the run: ${errorMessage(followed.error)}`} />`
      : study.attach && study.attach.outdated
        ? html`<${Callout}
            kind="warning"
            title="Use-case settings changed: attach the model again"
            actions=${html`<${Button} size="sm" href=${stepHref(study.id, "usecase")} icon="arrow-left">Attach again</${Button}>`}
          />`
        : null;

  return html`${header}
    <div class="xr-explore-page">
      ${callout}
      <${YourIP} study=${study} disabled=${running} />
      <section class="card xr-run-card" aria-label="Exploration">${card}</section>
      <div class="xr-disclosures">
        <${WorkloadsDetails} study=${study} uc=${uc} />
        <${RunAdvanced}
          profile=${profile || (defaults.data && defaults.data.profile)}
          samples=${samples}
          seed=${seed}
          onSamples=${(v) => {
            setTouched(true);
            setSamples(v);
          }}
          onSeed=${(v) => {
            setTouched(true);
            setSeed(v);
          }}
          defaults=${defaults.data}
          defaultsError=${defaults.error}
          disabled=${running}
        />
        <${PreviousRuns} study=${study} stored=${stored} activeId=${job && job.active ? jobId : null} />
      </div>
    </div>

    <${StepFooter}
      study=${study}
      step="explore"
      next=${running ? { disabled: true, reason: "Wait for the exploration to finish." } : lastDone ? { force: true } : undefined}
    />`;
}
