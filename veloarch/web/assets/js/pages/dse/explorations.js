/**
 * Library › Explorations.
 *   #/library/explorations              run panel for the selected data scope (use cases with their readiness, all /
 *                                       none; profile, Monte Carlo samples and seed under "Advanced"), one progress
 *                                       bar with cancel (re-attached after a reload), the run's summary, and every
 *                                       use case's latest exploration
 *   #/library/explorations/:uc/<view>   the results of one use case (shared views of results_view.js)
 * The scope (base data, a study's data, another data set) is chosen in the top bar (ScopeSelect).
 */
import { html, useEffect, useRef, useState } from "../../lib/preact.js";
import { air, airUrl, errorMessage } from "../../lib/api.js";
import { fmtInt, isNum } from "../../lib/format.js";
import { useScenario } from "../../lib/store.js";
import { useJob } from "../../lib/jobs.js";
import { useScopeName } from "../../lib/airchitec.js";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  ErrorPanel,
  Icon,
  InfoTip,
  PageHeader,
  RelTime,
  Section,
  Table,
  confirm,
  toast,
} from "../../lib/components.js";
import { VIEW_PATH, invalidate, readable, selFromQuery, ucName, useDefaults, useRunsList, useUseCases, viewFromPath } from "./results_common.js";
import { ExploreProgress, RunAdvanced, RunSummary, findActiveExploreJob, sampleProblem, seedProblem, useProfile } from "./results_run.js";
import { ResultsView } from "./results_view.js";

const enc = encodeURIComponent;
const BASE = "#/library/explorations";
const ucHref = (uc, view = "recommendation", sel = []) => `${BASE}/${enc(uc)}/${VIEW_PATH[view] || view}${sel.length ? `?sel=${sel.map(enc).join(",")}` : ""}`;

// ------------------------------------------------------------------------------------------------ run page
function UseCaseTable({ ucs, runs, chosen, setChosen, running }) {
  const byUc = new Map((runs || []).map((r) => [r.uc, r]));
  const ready = ucs.filter((u) => !(u.incomplete || []).length);
  const toggle = (id, on) => setChosen(on ? [...chosen, id] : chosen.filter((x) => x !== id));
  const columns = [
    {
      key: "pick",
      label: html`<span class="sr-only">Explore</span>`,
      className: "col-check",
      render: (u) => {
        const why = (u.incomplete || []).length ? readable(u.incomplete.join("; ")) : null;
        return html`<span data-tip=${why ? `Incomplete: ${why}` : null}><${Checkbox}
          checked=${chosen.includes(u.id)}
          disabled=${!!why || running}
          onChange=${(on) => toggle(u.id, on)}
          aria-label=${why ? `${u.name}: incomplete, cannot be explored` : `Explore ${u.name}`}
        /></span>`;
      },
    },
    {
      key: "name",
      label: "Use case",
      render: (u) => html`<div class="stack gap-2">
        <span class="cell-strong">${u.name || u.id}</span>
        ${u.owner_label || u.status ? html`<span class="small muted">${[u.owner_label, u.status].filter(Boolean).join(" · ")}</span>` : null}
      </div>`,
    },
    {
      key: "ready",
      label: "Readiness",
      render: (u) =>
        (u.incomplete || []).length
          ? html`<span class="status status-warning" data-tip=${readable(u.incomplete.join("; "))}><${Icon} name="triangle-alert" size=${14} />Incomplete</span>`
          : html`<span class="status"><${Icon} name="circle-check" size=${14} />Ready</span>`,
    },
    {
      key: "last",
      label: "Latest exploration",
      render: (u) => {
        const r = byUc.get(u.id);
        return r ? html`<${RelTime} value=${r.written} />` : html`<span class="muted">Never</span>`;
      },
    },
    {
      key: "open",
      label: "",
      align: "right",
      render: (u) => (byUc.has(u.id) && !(u.incomplete || []).length ? html`<${Button} size="sm" href=${ucHref(u.id)} iconRight="arrow-right">Results</${Button}>` : html`<span></span>`),
    },
  ];
  return html`<${Card}
    title="Use cases"
    subtitle=${`${fmtInt(ready.length)} of ${fmtInt(ucs.length)} ready`}
    padded=${false}
    actions=${html`<${Button} size="sm" variant="ghost" disabled=${running || !ready.length} onClick=${() => setChosen(ready.map((u) => u.id))}>Select ready</${Button}>
      <${Button} size="sm" variant="ghost" disabled=${running || !chosen.length} onClick=${() => setChosen([])}>Clear</${Button}>`}
  >
    <${Table}
      columns=${columns}
      rows=${ucs}
      rowKey="id"
      rowClass=${(u) => (chosen.includes(u.id) ? "is-selected" : null)}
      empty="No use cases in this data."
      ariaLabel="Use cases"
      class="xr-flush xr-wide"
    />
  </${Card}>`;
}

function RunPage({ query }) {
  const sc = useScenario();
  const scenario = sc.scenario;
  const scope = useScopeName(scenario);
  const ucs = useUseCases(scenario);
  const runs = useRunsList(scenario);
  const defaults = useDefaults();
  const profile = useProfile();
  const [chosen, setChosen] = useState(() => {
    const pre = query.get("uc");
    return pre ? [pre] : [];
  });
  const [samples, setSamples] = useState(null);
  const [seed, setSeed] = useState(null);
  const [touched, setTouched] = useState(false);
  const [jobId, setJobId] = useState(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(null);
  const startedHere = useRef(false);

  useEffect(() => {
    const d = defaults.data;
    if (!d || touched) return;
    if (isNum(d.samples)) setSamples(d.samples);
    if (isNum(d.seed)) setSeed(d.seed);
  }, [defaults.data]);

  // the choice belongs to a scope: forget use cases that the new scope does not have or cannot explore
  useEffect(() => {
    if (!ucs.data) return;
    const ok = new Set(ucs.data.filter((u) => !(u.incomplete || []).length).map((u) => u.id));
    setChosen((c) => c.filter((id) => ok.has(id)));
  }, [ucs.data]);

  // re-attach to an exploration of this scope that is still running (after a reload)
  useEffect(() => {
    let alive = true;
    findActiveExploreJob(scenario).then((j) => {
      if (alive && j) setJobId(j.id);
    });
    return () => {
      alive = false;
    };
  }, [scenario]);

  const followed = useJob("air", jobId, {
    onDone: (job) => {
      invalidate(`${(job.params && job.params.scenario) || scenario}|`);
      sc.bump();
      const n = ((job.result && job.result.ucs) || []).filter((u) => !u.skipped).length;
      toast.success(`${n === 1 ? "1 use case" : `${fmtInt(n)} use cases`} explored.`, { title: "Exploration finished" });
    },
    onFail: (job) => {
      invalidate(`${(job.params && job.params.scenario) || scenario}|`);
      sc.bump();
      if (job.status === "cancelled") toast("The exploration was cancelled. Use cases that had finished keep their results.");
    },
  });
  const job = followed.job;
  const running = !!(job && job.active) || starting;
  const invalid = sampleProblem(samples) || seedProblem(seed);

  const start = async () => {
    setStartError(null);
    setStarting(true);
    try {
      const j = await air.post("/api/jobs/explore", { scenario, ucs: chosen, samples, seed });
      startedHere.current = true;
      setJobId(j.id);
    } catch (err) {
      setStartError(err);
    } finally {
      setStarting(false);
    }
  };
  const cancel = async () => {
    const ok = await confirm({
      title: "Stop the exploration?",
      message: "It stops at its next step. Use cases that have finished keep their new results; the others keep their previous ones.",
      confirmLabel: "Stop exploration",
      danger: true,
    });
    if (ok) followed.cancel();
  };

  const list = ucs.data || [];
  const jobScope = job && job.scenario && job.scenario !== scenario ? job.scenario : null;
  const runLabel = chosen.length === 0 ? "Pick use cases" : chosen.length === 1 ? "Explore 1 use case" : `Explore ${chosen.length} use cases`;
  const scopeText = scope.base ? "Base data" : scope.study ? `Study ${scope.name}` : `Data set ${scope.name}`;

  return html`<${PageHeader}
      title="Explorations"
      description="Explore use cases and open their results."
      meta=${html`<span class="row gap-6"><${Icon} name="database" size=${14} /><span>${scopeText}</span><${InfoTip} text=${scope.base ? "The data chosen at the top right is explored. Base data documents are read-only; its explorations are kept." : "The data chosen at the top right is explored."} /></span>`}
    />
    ${ucs.error && !ucs.data
      ? html`<${ErrorPanel} title="The use cases could not be loaded" error=${ucs.error} onRetry=${ucs.reload} />`
      : html`<div class="xr-explore">
          <div class="xr-explore-main">
            ${!ucs.data
              ? html`<${Card} title="Use cases"><div class="loading-block"><span class="spinner" aria-hidden="true"></span></div></${Card}>`
              : list.length
                ? html`<${UseCaseTable} ucs=${list} runs=${runs.data} chosen=${chosen} setChosen=${setChosen} running=${running} />`
                : html`<${EmptyState} icon="target" title="No use cases here" action=${html`<${Button} href="#/library/usecases" icon="target">Use cases</${Button}>`} />`}
          </div>
          <aside class="xr-explore-side">
            <${Card} title="Run">
              <div class="stack gap-12">
                ${startError ? html`<${Callout} kind="error" title=${`Not started: ${errorMessage(startError)}`} />` : null}
                <${Button} variant="primary" icon="play" class="xr-run-btn" loading=${starting} disabled=${running || !chosen.length || !!invalid || samples === null} onClick=${start}>
                  ${runLabel}
                </${Button}>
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
              </div>
            </${Card}>
          </aside>
        </div>`}

    ${job
      ? html`<${Section}
          title=${job.active ? "Exploring" : "Last run"}
          description=${jobScope ? `In ${jobScope === "base" ? "the base data" : `the data set ${jobScope}`}` : null}
          actions=${!job.active ? html`<${Button} size="sm" variant="ghost" icon="x" onClick=${() => setJobId(null)}>Dismiss</${Button}>` : null}
        >
          <div class="stack gap-16">
            <${ExploreProgress} job=${job} ucs=${list} onCancel=${cancel} cancelling=${followed.cancelling} samples=${job.params && isNum(job.params.samples) ? job.params.samples : null} />
            ${job.status === "done" && job.result
              ? html`<${RunSummary} result=${job.result} ucs=${list} openHref=${jobScope ? null : (uc) => ucHref(uc)} />`
              : null}
          </div>
        </${Section}>`
      : null}
    ${followed.error && jobId
      ? html`<${Callout}
          kind="warning"
          title=${`Lost track of the run: ${errorMessage(followed.error)}`}
          class="mt-24"
          onDismiss=${() => setJobId(null)}
        />`
      : null}`;
}

// ------------------------------------------------------------------------------------------------ results page
function UcResults({ uc, viewPath, query }) {
  const { scenario } = useScenario();
  const scope = useScopeName(scenario);
  const ucs = useUseCases(scenario);
  const name = ucName(uc, ucs.data);
  const view = viewFromPath(viewPath);
  const sel = selFromQuery(query);
  const rerun = `${BASE}?uc=${enc(uc)}`;
  return html`<${PageHeader}
      title=${name}
      breadcrumb=${[{ label: "Explorations", href: BASE }, { label: name }]}
      description=${`Latest exploration · ${scope.base ? "base data" : scope.study ? `study ${scope.name}` : `data set ${scope.name}`}`}
      actions=${html`<${Button}
          variant="ghost"
          icon="download"
          href=${airUrl(`/api/reports?ucs=${enc(uc)}&parts=dse&format=md&scenario=${enc(scenario)}`)}
          download=${`exploration_${uc}.md`}
          title="The engine's report of this exploration, as a Markdown file"
        >Report</${Button}>
        <${Button} icon="refresh-cw" href=${rerun}>Run again</${Button}>`}
    />
    <${ResultsView} uc=${uc} scenario=${scenario} view=${view} sel=${sel} hrefFor=${(v, s = []) => ucHref(uc, v, s)} rerunHref=${rerun} ucLabel=${name} />`;
}

export default function Explorations({ params, query }) {
  if (params && params.uc) return html`<${UcResults} uc=${params.uc} viewPath=${params.view} query=${query} />`;
  return html`<${RunPage} query=${query} />`;
}

