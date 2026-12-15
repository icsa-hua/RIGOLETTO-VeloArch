/**
 * Library › Across use cases (#/library/across/<tab>): how architectures fit several use cases at once.
 *   overview            the fit matrix (use case × architecture) with a drill-down drawer per cell (?uc=&arch=)
 *   families[/<name>]   compute a platform family as a job, list the families, open one (?view=)
 *   builder             build an architecture with a live fit against every use case (?from=<source>:<id>)
 * The data scope (study data or base data) is the global one chosen in the top bar; writes need a study.
 * Parts live in across_overview.js, across_families.js, across_builder.js and across_common.js.
 */
import { html, useEffect } from "../../lib/preact.js";
import { navigate } from "../../lib/router.js";
import { useScenario } from "../../lib/store.js";
import { useAirData } from "../../lib/airchitec.js";
import { ErrorBoundary, PageHeader, Tabs } from "../../lib/components.js";
import { Overview } from "./across_overview.js";
import { Families } from "./across_families.js";
import { Builder } from "./across_builder.js";

const TABS = [
  { id: "overview", label: "Overview", icon: "grid-3x3" },
  { id: "families", label: "Families", icon: "blocks" },
  { id: "builder", label: "Builder", icon: "pencil-ruler" },
];

export default function AcrossPage({ params, query, path }) {
  const base = String(path || "").startsWith("/dse/") ? "/dse/across" : "/library/across";
  const parts = String(params.tab || "overview").split("/").filter(Boolean);
  const tab = TABS.some((t) => t.id === parts[0]) ? parts[0] : null;
  const sub = tab === "families" && parts.length > 1 ? parts.slice(1).join("/") : null;
  const { scenario, rev } = useScenario();
  const ucList = useAirData("/api/ucs");
  const ucs = Array.isArray(ucList.data) ? ucList.data : [];

  useEffect(() => {
    if (!tab) navigate(`${base}/overview`, { replace: true });
  }, [tab, base]);

  const common = { scenario, rev, base, query, ucs };
  return html`<${PageHeader}
      title="Across use cases"
      description="Compare architectures over every use case."
    />
    <${Tabs}
      class="across-tabs"
      ariaLabel="Across use cases"
      tabs=${TABS}
      value=${tab || "overview"}
      onChange=${(id) => navigate(`${base}/${id}`)}
    />
    <div class="across-panel" role="tabpanel">
      <${ErrorBoundary} key=${tab} title="This part of the page failed">
        ${tab === "families"
          ? html`<${Families} ...${common} sub=${sub} />`
          : tab === "builder"
            ? html`<${Builder} ...${common} />`
            : html`<${Overview} ...${common} />`}
      </${ErrorBoundary}>
    </div>`;
}
