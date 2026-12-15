/**
 * Study step 5 · Results (#/study/:id/results/<view>): the exploration results of the study's use case in the study's
 * data — Recommendation (with "Your model on this architecture" as a closed disclosure), Alternatives and Details —
 * through the shared results views (pages/dse/results_view.js). The selection of designs is kept in ?sel=.
 */
import { html, useMemo } from "../../lib/preact.js";
import { useApi, velo } from "../../lib/api.js";
import { fmtNum, fmtPct, fmtTime, isNum } from "../../lib/format.js";
import { useApp } from "../../lib/store.js";
import { Chart } from "../../lib/charts.js";
import { AirInstallHelp } from "../../lib/airchitec.js";
import { StepFooter, stepHref, useStudy } from "../../lib/study.js";
import { Badge, Button, Details, EmptyState, ErrorPanel, InfoTip, Loading, PageHeader, Stat, icon } from "../../lib/components.js";
import { VIEW_PATH, Verdict, cached, readable, selFromQuery, usePoints, useRunsList, viewFromPath } from "../dse/results_common.js";
import { ResultsView } from "../dse/results_view.js";
import { latestResult } from "../dse/results_run.js";
import { jobUtilisation } from "../dse/results_details.js";
import { NeedsIP, WithYourIP } from "../dse/own_ip.js";

const enc = encodeURIComponent;

// ------------------------------------------------------------------------------------------------ your model
/** A latency in ms as [value, unit] for a Stat, in the unit fmtTime picks ("6.94" "s", "25.7" "ms"). */
function latencyParts(ms) {
  if (!isNum(ms)) return ["–", ""];
  const text = fmtTime(ms / 1000);
  const m = /^(-?[\d.,]+) (\S+)$/.exec(text);
  return m ? [m[1], m[2]] : [text, ""];
}

function useRoofline(study) {
  const ids = (study.architecture_ids || []).join(",");
  return useApi(
    () =>
      study.model_id && ids
        ? cached(`roofline|${study.model_id}|${ids}`, () => velo.post("/api/evaluate", { model_ids: [study.model_id], architecture_ids: study.architecture_ids }), 60000)
        : Promise.resolve(null),
    [study.model_id, ids],
  );
}

/** The next "nice" axis end (1, 2, 2.5, 5 × 10^k) at or above v. */
function niceCeil(v) {
  if (!(v > 0)) return v;
  const k = 10 ** Math.floor(Math.log10(v));
  const f = v / k;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * k;
}

function deadlineOf(study, job) {
  if (isNum(study.deadline_ms)) return { ms: study.deadline_ms, from: "the deadline set in the study" };
  const rate = isNum(study.rate) ? study.rate : job && isNum(job.rate) ? job.rate : null;
  if (rate) return { ms: 1000 / rate, from: `one period at ${fmtNum(rate, 3)} per second` };
  return null;
}

function engineName(p, id) {
  const e = (p.engines || []).find((x) => x.instance_id === id);
  return e ? e.name || e.card : readable(id);
}

function YourModel({ study, d, rec }) {
  const s = usePoints(d.uc, rec ? [rec.point_id] : [], study.scenario);
  const roof = useRoofline(study);
  const p = s.data[0];
  const own = study.workload_id || (study.attach && study.attach.workload_id);
  const job = p && (p.jobs || []).find((j) => j.workload === own || j.job === own);
  const deadline = deadlineOf(study, job);
  const rows = ((roof.data && roof.data.results) || []).filter((r) => isNum(r.latency_ms));

  const option = useMemo(() => {
    if (!job || !isNum(job.latency_ms)) return null;
    const bars = [
      { name: "Recommended design", value: job.latency_ms, main: true },
      ...rows.map((r) => ({ name: `${r.architecture} (roofline)`, value: r.latency_ms, main: false })),
    ];
    const values = bars.map((b) => b.value).filter((v) => v > 0);
    const log = values.length > 1 && Math.max(...values) / Math.min(...values) > 40;
    return (t) => ({
      grid: { left: 4, right: 32, top: deadline ? 22 : 8 },
      xAxis: {
        type: log ? "log" : "value",
        name: log ? "Latency per inference (ms, log scale)" : "Latency per inference (ms)",
        axisLabel: { formatter: (v) => fmtNum(v, 3) },
        valueFormatter: (v) => fmtTime(v / 1000),
        // log axes run from one power of ten to another; a linear axis ends at a round number past the deadline
        max: log
          ? (ext) => 10 ** Math.ceil(Math.log10(Math.max(ext.max, deadline ? deadline.ms : 0) * 1.05))
          : deadline
            ? (ext) => niceCeil(Math.max(ext.max, deadline.ms) * 1.05)
            : undefined,
        min: log ? (ext) => 10 ** Math.floor(Math.log10(ext.min)) : undefined,
      },
      yAxis: { type: "category", data: bars.map((b) => b.name).reverse(), axisLabel: { width: 170, overflow: "truncate" } },
      tooltip: { trigger: "axis", valueFormatter: (v) => fmtTime(v / 1000) },
      series: [
        {
          name: "Latency",
          // bars need a zero baseline: on a logarithmic axis the values are drawn as dots instead
          type: log ? "scatter" : "bar",
          data: bars
            .map((b) =>
              log
                ? { value: [b.value, b.name], symbolSize: b.main ? 14 : 11, itemStyle: { color: b.main ? t.text : t.text4, borderColor: t.bg, borderWidth: 2 } }
                : { value: b.value, itemStyle: { color: b.main ? t.text : t.text4 } },
            )
            .reverse(),
          label: { show: true, position: "right", distance: 8, formatter: (o) => fmtTime((Array.isArray(o.value) ? o.value[0] : o.value) / 1000), fontSize: 11 },
          markLine: deadline
            ? {
                symbol: "none",
                silent: true,
                data: [{ xAxis: deadline.ms }],
                lineStyle: { color: t.text2, type: [4, 4], width: 1.5 },
                label: { formatter: "Deadline", position: "end", color: t.text2, fontSize: 11 },
              }
            : undefined,
        },
      ],
    });
  }, [job, rows.length, deadline && deadline.ms]);

  const table = job
    ? {
        columns: [
          { key: "name", label: "Where" },
          { key: "lat", label: "Latency", align: "right", render: (r) => fmtTime(r.value / 1000) },
          { key: "basis", label: "Estimated by", render: (r) => r.basis },
        ],
        rows: [
          { name: "Recommended design", value: job.latency_ms, basis: "Exploration engine, with the use case's other workloads" },
          ...rows.map((r) => ({ name: r.architecture, value: r.latency_ms, basis: "Roofline of step 2, your model alone" })),
        ],
      }
    : null;

  let body;
  let meta = null;
  if (s.loading && !p) body = html`<${Loading} label="Evaluating your model on the recommended design…" minHeight=${120} />`;
  else if (s.error) body = html`<${ErrorPanel} title="The recommended design could not be evaluated" error=${s.error} onRetry=${s.reload} />`;
  else if (!job) {
    meta = "Not included";
    body = html`<p class="small muted">Your model is not among this design's workloads: the exploration may be older than the attachment. Run it again.</p>`;
  } else {
    const util = jobUtilisation(job);
    const meets = isNum(job.latency_ms) && deadline ? job.latency_ms <= deadline.ms : job.feasible;
    const share = isNum(job.latency_ms) && deadline ? job.latency_ms / deadline.ms : null;
    const engines = [...new Set((job.assignment || []).map((a) => engineName(p, a.engine)))];
    meta = isNum(job.latency_ms) ? `${meets ? "Meets" : "Misses"} its deadline · ${fmtTime(job.latency_ms / 1000)}` : "Cannot run at its rate";
    body = html`<div class="xr-model">
      <div class="xr-model-facts">
        <div class="row row-wrap gap-8">
          ${isNum(job.latency_ms)
            ? html`<${Verdict} ok=${meets} okText="Meets its deadline" badText="Misses its deadline" />`
            : html`<${Verdict} ok=${false} badText="Cannot run at its rate" />`}
          <${Badge} variant="outline">${engines.length ? `Runs on ${engines.join(", ")}` : "Runs on the host core"}</${Badge}>
        </div>
        <div class="stat-grid xr-model-stats">
          <${Stat}
            label="Latency"
            value=${latencyParts(job.latency_ms)[0]}
            unit=${latencyParts(job.latency_ms)[1]}
            hint=${deadline ? `Deadline ${fmtTime(deadline.ms / 1000)}` : null}
            title=${deadline ? `Deadline ${fmtTime(deadline.ms / 1000)}: ${deadline.from}` : null}
          />
          <${Stat}
            label="Deadline used"
            value=${isNum(share) ? fmtNum(share * 100, share < 0.1 ? 2 : 3) : "–"}
            unit=${isNum(share) ? "%" : ""}
            hint=${isNum(share) ? (share <= 1 ? `${fmtPct(1 - share, 0)} headroom` : `${fmtPct(share - 1, 0)} over`) : null}
          />
          <${Stat}
            label="Utilisation"
            value=${isNum(util) ? fmtNum(util * 100, 3) : "–"}
            unit=${isNum(util) ? "%" : ""}
            title="Utilisation of the engines while your model runs, weighted by the time of each layer"
          />
        </div>
        ${(job.reasons || []).length
          ? html`<div><div class="xr-side-title">Why it cannot run as required</div><ul class="xr-why">${job.reasons.map((r, i) => html`<li key=${i}>${readable(r)}</li>`)}</ul></div>`
          : null}
        <div class="row row-wrap gap-4 small muted">
          <span>${study.model_name || "Your model"}${isNum(job.rate) ? ` at ${fmtNum(job.rate, 3)}/s` : ""}</span>
          <${InfoTip} text="The step-2 roofline estimates your model alone on each target, with compute and memory overlapping perfectly. The exploration engine maps every layer to the engines of the recommended design and shares them with the other workloads, so the numbers differ." />
          <${Button} size="sm" variant="ghost" icon="chart-spline" href=${stepHref(study.id, "hardware")}>Roofline</${Button}>
        </div>
      </div>
      <div class="xr-model-chart">
        ${option
          ? html`<${Chart}
              option=${option}
              height=${Math.max(150, 56 + 40 * (rows.length + 1))}
              table=${table}
              title="Latency of your model"
              ariaLabel="Latency of your model on the recommended design and on the hardware targets of step 2"
            />`
          : null}
        ${roof.error ? html`<p class="small muted">Roofline estimates unavailable: ${roof.error.message}</p>` : null}
      </div>
    </div>`;
  }
  return html`<${Details} summary="Your model on this architecture" meta=${meta}>${body}</${Details}>`;
}

// ------------------------------------------------------------------------------------------------ page
export default function StudyResults({ params, query }) {
  const { study } = useStudy();
  const { airAvailable } = useApp();
  const runs = useRunsList(study && study.scenario);
  if (!study) return null;
  if (airAvailable && study.scenario && runs.loading && !runs.data) return html`<${Loading} label="Loading the results…" minHeight=${240} />`;
  const view = viewFromPath(params.view);
  const sel = selFromQuery(query);
  const hrefFor = (v, s = []) => `${stepHref(study.id, "results")}/${VIEW_PATH[v] || v}${s.length ? `?sel=${s.map(enc).join(",")}` : ""}`;
  const ucLabel = study.use_case_name || study.use_case;
  const stored = !!(runs.data || []).some((r) => r.uc === study.use_case);
  const explored = (study.steps && study.steps.explore === "done") || (stored && !!latestResult(study, stored));
  const earlier = explored && !(study.steps && study.steps.explore === "done");
  const running = study.exploration && ["queued", "running"].includes(study.exploration.status);

  const header = html`<${PageHeader}
    title="Results"
    actions=${explored ? html`<${Button} variant="ghost" icon="refresh-cw" href=${stepHref(study.id, "explore")}>Run again</${Button}>` : null}
  />`;

  if (!airAvailable) {
    return html`${header}
      <${EmptyState} icon="puzzle" title="Exploration not installed">
        <div class="mt-24 xr-install"><${AirInstallHelp} /></div>
      </${EmptyState}>
      <${StepFooter} study=${study} step="results" />`;
  }

  if (!explored || !study.use_case || !study.scenario) {
    return html`${header}
      <${EmptyState}
        icon=${running ? icon("loader") : icon("chart-scatter")}
        title=${running ? "Exploration running" : "No results yet"}
        action=${html`<${Button} variant="primary" icon=${running ? icon("arrow-left") : icon("play")} href=${stepHref(study.id, "explore")}>${running ? "Follow progress" : "Go to exploration"}</${Button}>`}
      />
      <${StepFooter} study=${study} step="results" />`;
  }

  const notice = earlier
    ? {
        text: "Earlier run",
        tip: `The latest exploration ${study.exploration && study.exploration.status === "failed" ? "failed" : running ? "is still running" : "was cancelled"}; these results come from the last run that finished.`,
      }
    : null;
  return html`${header}
    <${ResultsView}
      notice=${notice}
      uc=${study.use_case}
      scenario=${study.scenario}
      view=${view}
      sel=${sel}
      hrefFor=${hrefFor}
      rerunHref=${stepHref(study.id, "explore")}
      ucLabel=${ucLabel}
      highlight=${study.workload_id}
      renderModel=${({ d, rec }) => html`<${YourModel} study=${study} d=${d} rec=${rec} />`}
      renderTop=${({ d, rec }) => html`<${NeedsIP} study=${study} uc=${d.uc || study.use_case} pid=${rec.point_id} />
        <${WithYourIP} study=${study} hrefFor=${hrefFor} units=${d.metric_units} />`}
    />
    <${StepFooter} study=${study} step="results" />`;
}
