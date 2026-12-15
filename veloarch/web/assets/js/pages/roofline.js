// Library › Roofline (#/library/roofline?models=a,b&hw=x,y&view=roofline): several models on several hardware
// targets. The selection lives in the address (shareable, survives reloads); results update as it changes.
import { html, useEffect, useState } from "../lib/preact.js";
import { useApi } from "../lib/api.js";
import { queryList, setQuery } from "../lib/router.js";
import { fmtFlops, fmtFlopRate, plural } from "../lib/format.js";
import { Button, Card, Checkbox, EmptyState, ErrorPanel, Loading, PageHeader, SearchInput, Tabs } from "../lib/components.js";
import { ArchitectureDialog, allArchitectures, useArchitectures } from "./velo/arch.js";
import {
  CompareChartCard,
  ExportButtons,
  ResultsCard,
  RooflineChartCard,
  RooflineKpis,
  useEvaluate,
} from "./velo/roofline_view.js";
import { taskLabel } from "./velo/common.js";

const DEFAULT_MODELS = 3;
const VIEWS = [
  { id: "roofline", label: "Roofline", icon: "chart-spline" },
  { id: "compare", label: "Compare", icon: "chart-bar" },
  { id: "table", label: "Table", icon: "table" },
];

function CheckGroup({ title, items, selected, onChange, search, footer }) {
  const [query, setQueryText] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((i) => `${i.label} ${i.meta || ""}`.toLowerCase().includes(q)) : items;
  const set = new Set(selected);
  const toggle = (id, on) => onChange(on ? [...selected, id] : selected.filter((x) => x !== id));
  const all = items.length > 0 && items.every((i) => set.has(i.id));
  return html`<div class="roof-group">
    <div class="roof-group-head">
      <span class="roof-group-title">${title} <span class="muted">${selected.length}/${items.length}</span></span>
      <${Button} size="sm" variant="ghost" onClick=${() => onChange(all ? [] : items.map((i) => i.id))}>${all ? "None" : "All"}</${Button}>
    </div>
    ${search && items.length > 8 ? html`<${SearchInput} value=${query} onChange=${setQueryText} placeholder=${`Search ${title.toLowerCase()}`} ariaLabel=${`Search ${title.toLowerCase()}`} class="mb-8" />` : null}
    <div class="roof-checks">
      ${shown.map((i) => html`<${Checkbox} key=${i.id} checked=${set.has(i.id)} onChange=${(on) => toggle(i.id, on)} label=${i.label} description=${i.meta} />`)}
      ${!shown.length ? html`<p class="small muted">Nothing matches.</p>` : null}
    </div>
    ${footer || null}
  </div>`;
}

export default function RooflinePage({ query }) {
  const models = useApi("/api/models");
  const archs = useArchitectures();
  const [dialog, setDialog] = useState(false);
  const qModels = queryList(query, "models");
  const qHw = queryList(query, "hw");
  const view = VIEWS.some((v) => v.id === query.get("view")) ? query.get("view") : "roofline";

  // first visit without a selection: the most recent models on every preset
  useEffect(() => {
    if (!models.data || !archs.data) return;
    const patch = {};
    if (!query.has("models")) patch.models = models.data.slice(0, DEFAULT_MODELS).map((m) => m.id);
    if (!query.has("hw")) patch.hw = (archs.data.presets || []).map((a) => a.id);
    if (Object.keys(patch).length) setQuery(patch);
  }, [!!models.data, !!archs.data]);

  const modelList = models.data || [];
  const archList = allArchitectures(archs.data);
  const selModels = qModels.filter((id) => modelList.some((m) => m.id === id));
  const selHw = qHw.filter((id) => archList.some((a) => a.id === id));
  const evaluation = useEvaluate(models.data && archs.data ? selModels : [], archs.data ? selHw : []);
  const data = evaluation.data;

  const setModels = (ids) => setQuery({ models: ids.length ? ids : "" });
  const setHw = (ids) => setQuery({ hw: ids.length ? ids : "" });

  const loadError = models.error || archs.error;
  const panel = html`<${Card} class="roof-panel" title="Compare">
    ${!models.data || !archs.data
      ? html`<${Loading} label="Loading…" />`
      : html`
          <${CheckGroup}
            title="Models"
            search
            items=${modelList.map((m) => ({ id: m.id, label: m.name, meta: `${taskLabel(m.task_type)} · ${fmtFlops(m.operations)}` }))}
            selected=${selModels}
            onChange=${setModels}
            footer=${!modelList.length ? html`<p class="small muted">No models yet. <a href="#/library/models">Add a model</a>.</p>` : null}
          />
          <${CheckGroup}
            title="Hardware"
            items=${archList.map((a) => ({ id: a.id, label: a.name, meta: fmtFlopRate(a.peak_compute) }))}
            selected=${selHw}
            onChange=${setHw}
            footer=${html`<${Button} size="sm" variant="ghost" icon="plus" class="mt-8" onClick=${() => setDialog(true)}>New architecture</${Button}>`}
          />
        `}
  </${Card}>`;

  let results;
  if (loadError) results = html`<${ErrorPanel} title="The models or the hardware could not be loaded" error=${loadError} onRetry=${() => { models.reload(); archs.reload(); }} />`;
  else if (models.data && !modelList.length) {
    results = html`<${EmptyState} icon="boxes" title="No models yet" action=${html`<${Button} variant="primary" href="#/library/models" icon="plus">Add a model</${Button}>`} />`;
  } else if (models.data && archs.data && (!selModels.length || !selHw.length)) {
    results = html`<${EmptyState}
      icon="chart-spline"
      title=${!selModels.length ? "Choose a model" : "Choose a hardware target"}
    />`;
  } else if (evaluation.error) {
    results = html`<${ErrorPanel} title="The comparison could not be computed" error=${evaluation.error} onRetry=${evaluation.reload} />`;
  } else if (!data) {
    results = html`<${Loading} label="Computing the roofline…" />`;
  } else {
    results = html`<${Loading} loading=${evaluation.loading} label="Updating…">
      <div class="stack gap-16">
        <${RooflineKpis} data=${data} />
        <${Tabs} tabs=${VIEWS} value=${view} onChange=${(v) => setQuery({ view: v === "roofline" ? "" : v })} ariaLabel="Result views" />
        ${view === "roofline" ? html`<${RooflineChartCard} data=${data} />` : null}
        ${view === "compare" ? html`<${CompareChartCard} data=${data} />` : null}
        ${view === "table" ? html`<${ResultsCard} data=${data} />` : null}
      </div>
    </${Loading}>`;
  }

  return html`<${PageHeader}
      title="Roofline"
      description=${data ? `${plural(data.models.length, "model")} on ${plural(data.architectures.length, "hardware target")}` : "Models side by side on hardware"}
      actions=${data ? html`<${ExportButtons} data=${data} name="roofline" />` : null}
    />
    <div class="roof-layout">
      ${panel}
      <div class="roof-results">${results}</div>
    </div>
    <${ArchitectureDialog}
      open=${dialog}
      mode="new"
      onClose=${() => setDialog(false)}
      onSaved=${(a) => {
        setDialog(false);
        archs.reload();
        setHw([...selHw, a.id]);
      }}
    />`;
}
