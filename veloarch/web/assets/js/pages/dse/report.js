// Library › Reports (#/library/reports): the exploration engine's report for any use cases of the current data scope
// (a study's data or the base data): choose use cases and parts, read it here in our prose style, print it (a print
// view in a new window) or download it as Markdown. The slow "fit across use cases" part is fetched on its own with
// an explanatory progress state. Data: GET /airchitec/api/ucs and /airchitec/api/reports.
import { html, useEffect, useMemo, useRef, useState } from "../../lib/preact.js";
import { downloadBlob, errorMessage } from "../../lib/api.js";
import { fmtDateAbs, plural } from "../../lib/format.js";
import { useApp, useScenario } from "../../lib/store.js";
import { useStudy } from "../../lib/study.js";
import { Button, Card, Checkbox, Details, EmptyState, ErrorPanel, InfoTip, Loading, PageHeader, toast, useMediaQuery } from "../../lib/components.js";
import {
  ENGINE_PARTS,
  EngineSection,
  PartHead,
  ReportCover,
  SlowNotice,
  engineFooter,
  fetchEngineMarkdown,
  openPrintView,
  reportFileName,
  useEngineReport,
} from "./report_common.js";
import { useUcList } from "./uc_common.js";
import { useAirData } from "../../lib/airchitec.js";

const PART_TITLE = { profile: "Use-case profile", dse: "Exploration results", fit: "Fit across use cases" };

export default function ReportsPage() {
  const { info } = useApp();
  const { scenario, isBase } = useScenario();
  const studyCtx = useStudy();
  const list = useUcList();
  const runs = useAirData("/api/results");
  const explored = new Set(((runs.data || [])).map((r) => r.uc));
  const ucs = list.data || [];
  const [chosen, setChosen] = useState(null);
  const [parts, setParts] = useState({ profile: true, dse: true, fit: false });
  const [downloading, setDownloading] = useState(false);
  const paper = useRef(null);

  const study = studyCtx && (studyCtx.studies || []).find((s) => s.scenario === scenario || s.id === scenario);
  const scopeName = isBase ? "Base data" : study ? `Study “${study.name}”` : `Study data “${scenario}”`;

  // first visit in a scope: the study's own use case, else the first one
  useEffect(() => {
    if (!list.data) return;
    const ids = new Set(ucs.map((u) => u.id));
    setChosen((prev) => {
      const kept = (prev || []).filter((id) => ids.has(id));
      if (kept.length) return kept;
      const own = study && study.use_case && ids.has(study.use_case) ? study.use_case : null;
      return own ? [own] : ucs.length ? [ucs[0].id] : [];
    });
  }, [list.data, scenario]);

  const selected = chosen || [];
  const order = useMemo(() => ucs.map((u) => u.id).filter((id) => selected.includes(id)), [ucs, selected]);
  const fastParts = ["profile", "dse"].filter((p) => parts[p]);
  const fast = useEngineReport({ ucs: order, parts: fastParts, scenario, enabled: order.length > 0 && fastParts.length > 0 && !!(runs.data || runs.error) });
  const fit = useEngineReport({ ucs: order, parts: ["fit"], scenario, enabled: order.length > 0 && parts.fit });
  const quick = info && info.airchitec && info.airchitec.profile === "test";
  const nameOf = (id) => (ucs.find((u) => u.id === id) || {}).name || id;
  const toggleUc = (id) => (on) => setChosen((prev) => (on ? [...(prev || []), id] : (prev || []).filter((x) => x !== id)));
  const togglePart = (id) => (on) => setParts((p) => ({ ...p, [id]: on }));
  const nothing = !order.length || !Object.values(parts).some(Boolean);
  const title = order.length === 1 ? nameOf(order[0]) : `${plural(order.length, "use case")}`;
  const date = fmtDateAbs(new Date().toISOString());
  const footer = engineFooter(info);

  const downloadMd = async () => {
    setDownloading(true);
    try {
      const md = await fetchEngineMarkdown({ ucs: order, parts: ["profile", "dse", "fit"].filter((p) => parts[p]), scenario });
      const head = [`# Use-case report: ${title}`, "", `${scopeName} · ${date}`, "", ...order.map((id) => `- ${nameOf(id)}`), ""];
      const tail = footer ? ["", "---", "", `Made with VeloArch ${info ? info.version : ""}. ${footer}.`] : [];
      downloadBlob([...head, md, ...tail].join("\n"), reportFileName(title, "md"), "text/markdown");
    } catch (err) {
      toast.error(errorMessage(err), { title: "The Markdown could not be created" });
    } finally {
      setDownloading(false);
    }
  };

  const sections = [];
  for (const id of order) {
    for (const part of ["profile", "dse", "fit"]) {
      if (!parts[part]) continue;
      const source = part === "fit" ? fit : fast;
      const section = (source.sections || []).find((s) => s.uc === id && s.part === part);
      sections.push({ id, part, section, source, missing: part === "dse" && runs.data && !explored.has(id) });
    }
  }

  const narrow = useMediaQuery("(max-width: 1099px)");
  const contents = html`<${Card} title="Contents" subtitle=${scopeName}>
                  <div class="report-options-group">
                    <div class="row row-between report-options-label">
                      <span>Use cases</span>
                      <span class="row gap-4">
                        <button type="button" class="link-btn small" onClick=${() => setChosen(ucs.map((u) => u.id))}>All</button>
                        <span class="subtle">·</span>
                        <button type="button" class="link-btn small" onClick=${() => setChosen([])}>None</button>
                      </span>
                    </div>
                    <div class="report-uc-list">
                      ${ucs.map((u) => html`<${Checkbox} key=${u.id} label=${u.name || u.id} checked=${selected.includes(u.id)} onChange=${toggleUc(u.id)} />`)}
                    </div>
                  </div>
                  <div class="report-options-group">
                    <div class="report-options-label">Parts</div>
                    ${ENGINE_PARTS.map(
                      (p) => html`<div key=${p.id} class="row gap-4">
                        <${Checkbox} label=${p.label} checked=${parts[p.id]} onChange=${togglePart(p.id)} />
                        ${p.slow ? html`<${InfoTip} text="Slow the first time: it explores every use case." />` : null}
                      </div>`,
                    )}
                  </div>
                </${Card}>`;

  return html`<${PageHeader}
      title="Reports"
      description="Engine reports for chosen use cases"
      actions=${html`<${Button} icon="printer" disabled=${nothing} onClick=${() => openPrintView(paper.current, `Use-case report: ${title}`)}>Save as PDF</${Button}>
        <${Button} icon="download" loading=${downloading} disabled=${nothing} onClick=${downloadMd}>Download Markdown</${Button}>`}
    />
    ${list.error && !list.data
      ? html`<${ErrorPanel} title="The use cases could not be loaded" error=${list.error} onRetry=${list.reload} />`
      : !list.data
        ? html`<${Loading} label="Loading the use cases…" />`
        : !ucs.length
          ? html`<${EmptyState} icon="file-text" title="No use cases yet" action=${html`<${Button} href="#/library/usecases" icon="target">Use cases</${Button}>`} />`
          : html`<div class="report-layout">
              <aside class="report-options">
                ${narrow ? html`<${Details} summary="Contents" meta=${`${plural(order.length, "use case")}`}>${contents}</${Details}>` : contents}
              </aside>
              <div class="report-paper">
                <article class="report-doc" ref=${paper}>
                  <${ReportCover}
                    kicker="Use-case report"
                    title=${title}
                    subtitle=${`${scopeName} · ${date}`}
                    items=${order.length > 1 ? [["Use cases", order.map(nameOf).join(", ")]] : []}
                  />
                  ${nothing
                    ? html`<p class="report-empty-part">Tick a use case and a part.</p>`
                    : html`
                        ${fast.error
                          ? html`<div class="report-part report-hide-print"><${ErrorPanel} title="The report could not be created" error=${fast.error} onRetry=${fast.reload} /></div>`
                          : null}
                        ${sections.map(({ id, part, section, source, missing }) =>
                          missing
                            ? html`<section key=${`${id}-${part}`} class="report-part">
                                <${PartHead} kicker=${PART_TITLE[part]} title=${nameOf(id)} />
                                <p class="report-empty-part">Not explored yet.</p>
                              </section>`
                            : section
                            ? html`<${EngineSection} key=${`${id}-${part}`} section=${section} kicker=${PART_TITLE[part]} title=${nameOf(id)} />`
                            : source.error
                              ? part === "fit"
                                ? html`<section key=${`${id}-${part}`} class="report-part report-hide-print">
                                    <${PartHead} kicker=${PART_TITLE[part]} title=${nameOf(id)} />
                                    <${ErrorPanel} title="The fit could not be computed" error=${source.error} onRetry=${source.reload} />
                                  </section>`
                                : null
                              : html`<section key=${`${id}-${part}`} class="report-part report-hide-print">
                                  <${PartHead} kicker=${PART_TITLE[part]} title=${nameOf(id)} />
                                  ${part === "fit"
                                    ? html`<${SlowNotice} elapsed=${source.elapsed} quick=${quick} onCancel=${() => togglePart("fit")(false)} />`
                                    : html`<${Loading} label="Creating the report…" />`}
                                </section>`,
                        )}
                      `}
                  <footer class="report-foot">
                    Made with VeloArch ${info ? info.version : ""}.${footer ? ` ${footer}.` : ""} Numbers rest on assumed or estimated parameters unless their source says otherwise.
                  </footer>
                </article>
              </div>
            </div>`}`;
}

