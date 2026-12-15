// Study step 6 · Report (#/study/<id>/report): the COMPLETE record of the study — everything the other steps keep
// out of sight is here (§10.11): the model analysis with its layer table and warnings, the hardware and its roofline
// with both latencies, the use case's budgets, criteria and assumed workloads, how the model joined it (cross-check,
// operators), the exploration settings, the recommendation (why, what would change it, robustness, trust, partner IP,
// gaps), the five best alternatives and the exploration engine's own report parts.
// The left column is the table of contents (click to jump, tick to include); the document also prints its contents.
// Save as PDF opens a print view; Download Markdown converts the same document (engine parts come as the engine's
// Markdown). Data: GET /api/models/{id}, POST /api/evaluate, GET /api/studies/{id}/usecase-preview,
// /airchitec/api/ucs/{uc}, /airchitec/api/results/{uc}[/points…], /airchitec/api/explore/defaults,
// /airchitec/api/reports?…&format=html|md (all with ?scenario=<study data>).
import { html, useRef, useState } from "../../lib/preact.js";
import { air, downloadBlob, errorMessage, useApi, velo, withScenario } from "../../lib/api.js";
import { fmtDateAbs } from "../../lib/format.js";
import { useApp } from "../../lib/store.js";
import { StepFooter, stepHref, useStudy } from "../../lib/study.js";
import { Button, Callout, Checkbox, Details, ErrorPanel, InfoTip, Loading, PageHeader, cx, toast, useMediaQuery } from "../../lib/components.js";
import {
  EngineSection,
  ModelPart,
  PartHead,
  ReportCover,
  SlowNotice,
  domToMarkdown,
  engineFooter,
  fetchEngineMarkdown,
  openPrintView,
  reportFileName,
  useEngineReport,
} from "../dse/report_common.js";
import {
  AlternativesPart,
  AttachPart,
  ExplorationPart,
  HardwarePart,
  LayerTablePart,
  REPORT_SECTIONS,
  RecommendationPart,
  ReportToc,
  SummaryPart,
  UseCasePart,
  YourIPPart,
} from "../dse/report_study.js";
import { withYourIPRows } from "../dse/own_ip.js";

const enc = encodeURIComponent;
const DEFAULT_ON = Object.fromEntries(REPORT_SECTIONS.map((s) => [s.id, !s.slow]));

export default function ReportStep() {
  const { study } = useStudy();
  if (!study) return null;
  return html`<${StudyReport} key=${study.id} study=${study} />`;
}

function StudyReport({ study }) {
  const { info, airAvailable } = useApp();
  const paper = useRef(null);
  const [parts, setParts] = useState(DEFAULT_ON);
  const [downloading, setDownloading] = useState(false);
  const toggle = (k) => (on) => setParts((p) => ({ ...p, [k]: on }));

  const hasModel = !!study.model_id && !study.model_missing;
  const uc = study.use_case;
  const scope = study.scenario;
  const engineOk = airAvailable && !!uc && !!scope;
  const explored = study.steps && study.steps.explore === "done";

  // ---- data
  const model = useApi(() => velo.get(`/api/models/${enc(study.model_id)}`), [study.model_id], { enabled: hasModel });
  const archIds = (study.architecture_ids || []).join(",");
  const evaluation = useApi(
    () => velo.post("/api/evaluate", { model_ids: [study.model_id], architecture_ids: study.architecture_ids }),
    [study.model_id, archIds],
    { enabled: hasModel && (study.architecture_ids || []).length > 0 },
  );
  const rows = evaluation.data ? evaluation.data.results : (study.architecture_ids || []).length ? null : [];
  const archs = evaluation.data ? evaluation.data.architectures : null;
  const attachStatus = (study.attach || {}).status;
  const preview = useApi(() => velo.get(`/api/studies/${enc(study.id)}/usecase-preview`, { query: { uc } }), [study.id, uc, attachStatus], { enabled: engineOk });
  const ucDetail = useApi(() => air.get(withScenario(`/api/ucs/${enc(uc)}`, scope)), [uc, scope, attachStatus], { enabled: engineOk });
  const runKey = study.exploration ? study.exploration.finished_at || study.exploration.job_id : null;
  const summary = useApi(() => air.get(withScenario(`/api/results/${enc(uc)}`, scope)), [uc, scope, runKey], { enabled: engineOk && explored });
  const rec = summary.data && (summary.data.recommendations || [])[0];
  const pid = rec ? rec.point_id : null;
  const point = useApi(() => air.get(withScenario(`/api/results/${enc(uc)}/points/${enc(pid)}`, scope)), [uc, scope, pid, runKey], { enabled: engineOk && !!pid });
  const alts = useApi(() => air.get(withScenario(`/api/results/${enc(uc)}/points?table=all&limit=5&brief=1`, scope)), [uc, scope, runKey], { enabled: engineOk && explored });
  const defaults = useApi(() => air.get("/api/explore/defaults"), [], { enabled: !!airAvailable });
  const own = useApi(() => withYourIPRows(uc, scope), [uc, scope, runKey], { enabled: engineOk && explored });
  const hasOwn = !!(own.data && own.data.cards.length);

  const fastParts = ["profile", explored ? "dse" : null].filter((p) => p && parts[p]);
  const fast = useEngineReport({ ucs: uc ? [uc] : [], parts: fastParts, scenario: scope, enabled: engineOk && fastParts.length > 0 });
  const fit = useEngineReport({ ucs: uc ? [uc] : [], parts: ["fit"], scenario: scope, enabled: engineOk && parts.fit });
  const quick = info && info.airchitec && info.airchitec.profile === "test";

  // ---- what the document contains (in order)
  const available = (s) => (s.own ? engineOk && hasOwn : s.group === "model" ? hasModel : s.group === "engine" ? engineOk : true);
  const shown = REPORT_SECTIONS.filter((s) => parts[s.id] && available(s));
  const sectionFor = (list, part) => (list || []).find((s) => s.part === part) || (list && list.length === 1 && !list[0].part ? list[0] : null);
  const title = study.name;
  const ucName = study.use_case_name || uc;
  const date = fmtDateAbs(new Date().toISOString());
  const footer = engineFooter(info);

  const jump = (id) => {
    const el = document.getElementById(`rp-${id}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const downloadMd = async () => {
    setDownloading(true);
    try {
      const engineParts = ["profile", explored ? "dse" : null, "fit"].filter((p) => p && parts[p]);
      const engineMd = {};
      if (engineOk) {
        for (const p of engineParts) {
          // eslint-disable-next-line no-await-in-loop
          const md = await fetchEngineMarkdown({ ucs: [uc], parts: [p], scenario: scope });
          const label = (REPORT_SECTIONS.find((s) => s.id === p) || {}).label || p;
          engineMd[p] = `## ${label}\n\n${md.replace(/^#{1,6}\s/gm, (h) => `#${h}`)}`;
        }
      }
      downloadBlob(domToMarkdown(paper.current, engineMd), reportFileName(title, "md"), "text/markdown");
    } catch (err) {
      toast.error(errorMessage(err), { title: "The Markdown could not be created" });
    } finally {
      setDownloading(false);
    }
  };

  const nothing = !shown.length;
  const narrow = useMediaQuery("(max-width: 1099px)");
  const groups = [
    { id: "study", label: null },
    { id: "model", label: "Model", note: hasModel ? null : "No model yet" },
    { id: "engine", label: "Use case and results", note: !airAvailable ? "Exploration is not installed" : !uc ? "No use case yet" : null },
  ];

  const nav = html`<nav class="card report-nav" aria-label="Contents">
          <div class="report-nav-head">Contents<${InfoTip} text="Click a part to jump to it; untick it to leave it out of the PDF and Markdown." /></div>
          ${groups.map(
            (g) => html`<div key=${g.id} class="report-nav-group">
              ${g.label ? html`<div class="report-nav-label">${g.label}${g.note ? html`<span class="muted"> · ${g.note}</span>` : null}</div>` : null}
              ${REPORT_SECTIONS.filter((s) => s.group === g.id && (!s.own || hasOwn)).map(
                (s) => html`<div key=${s.id} class=${cx("report-nav-row", !available(s) && "is-off")}>
                  <${Checkbox} checked=${parts[s.id] && available(s)} disabled=${!available(s)} onChange=${toggle(s.id)} aria-label=${`Include ${s.label}`} />
                  <button type="button" class="report-nav-link" disabled=${!parts[s.id] || !available(s)} onClick=${() => jump(s.id)}>${s.label}</button>
                  ${s.slow ? html`<${InfoTip} text="Slow the first time: it explores every use case." />` : null}
                </div>`,
              )}
            </div>`,
          )}
        </nav>`;

  return html`<${PageHeader}
      title="Report"
      actions=${html`<${Button} icon="printer" disabled=${nothing} onClick=${() => openPrintView(paper.current, title)}>Save as PDF</${Button}>
        <${Button} icon="download" loading=${downloading} disabled=${nothing} onClick=${downloadMd}>Download Markdown</${Button}>`}
    />
    ${!hasModel
      ? html`<${Callout} kind="warning" title="This study has no model yet" class="mb-16" actions=${html`<${Button} size="sm" href=${stepHref(study.id, "model")} icon="arrow-left">Go to model</${Button}>`} />`
      : null}
    <div class="report-layout">
      <aside class="report-options">
        ${narrow ? html`<${Details} summary="Contents" meta=${`${shown.length} parts`}>${nav}</${Details}>` : nav}
      </aside>

      <div class="report-paper">
        <article class="report-doc" ref=${paper}>
          <${ReportCover} kicker="VeloArch study report" title=${title} subtitle=${`${ucName ? `${ucName} · ` : ""}${date}`} />
          ${shown.length > 2 ? html`<${ReportToc} sections=${shown} />` : null}
          ${nothing ? html`<p class="report-empty-part">Tick at least one part under Contents.</p>` : null}
          ${parts.summary
            ? html`<${SummaryPart} study=${study} model=${model.data} rows=${rows} point=${point.data} rec=${rec} summary=${summary.data} />`
            : null}
          ${hasModel && (parts.model || parts.layers)
            ? model.error
              ? html`<div class="report-part report-hide-print"><${ErrorPanel} title="The model could not be loaded" error=${model.error} onRetry=${model.reload} /></div>`
              : !model.data
                ? html`<${Loading} label="Loading the model…" />`
                : html`${parts.model ? html`<${ModelPart} model=${model.data} />` : null}${parts.layers ? html`<${LayerTablePart} model=${model.data} />` : null}`
            : null}
          ${hasModel && parts.hardware ? html`<${HardwarePart} rows=${rows} archs=${archs} error=${evaluation.error} />` : null}
          ${engineOk
            ? html`
                ${parts.usecase ? html`<${UseCasePart} study=${study} detail=${ucDetail.data} preview=${preview.data} />` : null}
                ${parts.attach ? html`<${AttachPart} study=${study} />` : null}
                ${parts.exploration ? html`<${ExplorationPart} study=${study} summary=${summary.data} defaults=${defaults.data} info=${info} />` : null}
                ${summary.error && (parts.recommendation || parts.alternatives)
                  ? html`<div class="report-part report-hide-print"><${ErrorPanel} title="The results could not be loaded" error=${summary.error} onRetry=${summary.reload} /></div>`
                  : null}
                ${parts.recommendation ? html`<${RecommendationPart} study=${study} summary=${summary.data} point=${point.data} defaults=${defaults.data} />` : null}
                ${parts.alternatives ? html`<${AlternativesPart} summary=${summary.data} alts=${alts.data} />` : null}
                ${parts.yourip && hasOwn ? html`<${YourIPPart} own=${own.data} summary=${summary.data} />` : null}
                ${fast.error && (parts.profile || parts.dse)
                  ? html`<div class="report-part report-hide-print"><${ErrorPanel} title="The engine's report could not be created" error=${fast.error} onRetry=${fast.reload} /></div>`
                  : null}
                ${parts.profile
                  ? fast.sections && sectionFor(fast.sections, "profile")
                    ? html`<${EngineSection} id="profile" section=${sectionFor(fast.sections, "profile")} kicker="Exploration engine" title=${`Use-case profile: ${ucName}`} />`
                    : !fast.error
                      ? html`<section class="report-part" id="rp-profile" data-engine="profile"><${PartHead} kicker="Exploration engine" title="Use-case profile" /><${Loading} label="Creating the report…" /></section>`
                      : null
                  : null}
                ${parts.dse
                  ? explored
                    ? fast.sections && sectionFor(fast.sections, "dse")
                      ? html`<${EngineSection} id="dse" section=${sectionFor(fast.sections, "dse")} kicker="Exploration engine" title="Exploration results" />`
                      : null
                    : html`<section class="report-part" id="rp-dse" data-part="dse">
                        <${PartHead} kicker="Exploration engine" title="Exploration results" />
                        <p class="report-empty-part">No exploration has finished yet. <a class="report-hide-print" href=${stepHref(study.id, "explore")}>Run it</a></p>
                      </section>`
                  : null}
                ${parts.fit
                  ? fit.sections && sectionFor(fit.sections, "fit")
                    ? html`<${EngineSection} id="fit" section=${sectionFor(fit.sections, "fit")} kicker="Exploration engine" title="Fit across use cases" />`
                    : html`<section class="report-part report-hide-print" id="rp-fit">
                        <${PartHead} kicker="Exploration engine" title="Fit across use cases" />
                        ${fit.error
                          ? html`<${ErrorPanel} title="The fit could not be computed" error=${fit.error} onRetry=${fit.reload} />`
                          : html`<${SlowNotice} elapsed=${fit.elapsed} quick=${quick} onCancel=${() => toggle("fit")(false)} />`}
                      </section>`
                  : null}
              `
            : null}
          <footer class="report-foot">
            Made with VeloArch ${info ? info.version : ""}.${footer ? ` ${footer}.` : ""}
            ${engineOk ? " Numbers from the exploration engine rest on assumed or estimated parameters unless their source says otherwise." : ""}
          </footer>
        </article>
      </div>
    </div>
    <${StepFooter} study=${study} step="report" next=${{ label: "Back to your studies", href: "#/", force: true }} />`;
}
