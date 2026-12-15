/**
 * "Your IP": the IP cards a visitor adds to a study's data (origin "user"), which the exploration builds designs
 * from, and the best designs that use them.
 *
 * Exports
 *   useOwnCards(scenario)             → useApi result; data = the study's own cards (GET /airchitec/api/cards)
 *   useWithOwnIP(uc, scenario, cards) → useApi result; data = the best designs using any of the cards (at most
 *                                       WITH_MAX, by rank; GET /airchitec/api/results/<uc>/points?text=<card id>)
 *   YourIP{study, disabled}           the Exploration step's optional section: the own cards (edit / remove) and
 *                                     "Add your IP" (the card wizard, back to this step afterwards)
 *   WithYourIP{study, hrefFor}        "With your IP" on the results: name, feasible, latency, power, area of each
 *                                     design, linked to its diagram; nothing when the study has no own card
 *   withYourIPRows(uc, scenario)      → Promise<{cards, rows}> the same data, for the report
 *   NeedsIP{study, pid, uc}           "Needs an IP for: …": functions no card provides (the design's "needs an IP"
 *                                     notes), with a link to Your IP; nothing when there are none
 */
import { html, useState } from "../../lib/preact.js";
import { stepHref } from "../../lib/study.js";
import { air, useApi } from "../../lib/api.js";
import { useScenario } from "../../lib/store.js";
import { Button, Icon, IconButton, InfoTip, Loading, Table } from "../../lib/components.js";
import { RemoveDialog, classLabel } from "./data_common.js";
import { Verdict, cached, fmtMetric, openNeeds, usePoints, useSummary } from "./results_common.js";

const enc = encodeURIComponent;
export const WITH_MAX = 3;

const ownOf = (list) => (Array.isArray(list) ? list.filter((c) => c.origin === "user") : []);
const rowsOf = (r) => (Array.isArray(r) ? r : (r && (r.items || r.points || r.rows)) || []);

export function useOwnCards(scenario) {
  const sc = useScenario();
  const rev = sc ? sc.rev : 0;
  return useApi(() => (scenario ? air.get("/api/cards", { query: { scenario } }).then(ownOf) : Promise.resolve([])), [scenario, rev]);
}

async function bestWith(uc, scenario, cards) {
  const lists = await Promise.all(
    cards.map((c) =>
      cached(`${scenario}|with|${uc}|${c.id}`, () => air.get(`/api/results/${enc(uc)}/points`, { query: { scenario, text: c.id, limit: WITH_MAX, brief: 1 } }), 30000).then(rowsOf),
    ),
  );
  const seen = new Map();
  for (const p of lists.flat()) if (p && p.id && !seen.has(p.id)) seen.set(p.id, p);
  return [...seen.values()].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9)).slice(0, WITH_MAX);
}

export async function withYourIPRows(uc, scenario) {
  const cards = ownOf(await air.get("/api/cards", { query: { scenario } }));
  return { cards, rows: cards.length && uc ? await bestWith(uc, scenario, cards) : [] };
}

export function useWithOwnIP(uc, scenario, cards) {
  const ids = (cards || []).map((c) => c.id).join(",");
  return useApi(() => (uc && scenario && ids ? bestWith(uc, scenario, cards) : Promise.resolve([])), [uc, scenario, ids]);
}

const NEEDS_TIP = "No IP in this library provides these. Add yours under Your IP.";

/** The open needs of the study's latest recommended design ([] before any exploration). */
function useLastNeeds(study) {
  const explored = !!(study.steps && study.steps.explore === "done");
  const s = useSummary(explored ? study.use_case : null, study.scenario);
  const rec = s.data && (s.data.recommendations || [])[0];
  const p = usePoints(study.use_case, rec ? [rec.point_id] : [], study.scenario);
  return openNeeds(p.data[0] && p.data[0].notes);
}

export function NeedsIP({ study, pid, uc }) {
  const p = usePoints(uc || study.use_case, pid ? [pid] : [], study.scenario);
  const needs = openNeeds(p.data[0] && p.data[0].notes);
  if (!needs.length) return null;
  return html`<div class="xr-needs">
    <${Icon} name="puzzle" size=${15} />
    <span>Needs an IP for: ${needs.join(", ")}</span>
    <${InfoTip} text=${NEEDS_TIP} />
    <a class="xr-needs-link" href=${`${stepHref(study.id, "explore")}`}>Your IP</a>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ exploration step
export function YourIP({ study, disabled }) {
  const own = useOwnCards(study.scenario);
  const needs = useLastNeeds(study);
  const [removing, setRemoving] = useState(null);
  const base = `#/study/${enc(study.id)}/ip`;
  const cards = own.data || [];
  return html`<section class="card xr-own" aria-labelledby="xr-own-title">
    <div class="xr-own-head">
      <h2 class="xr-own-title" id="xr-own-title">Your IP <span class="muted">· optional</span></h2>
      <${Button} size="sm" icon="plus" href=${disabled ? undefined : `${base}/new`} disabled=${disabled}>Add your IP</${Button}>
    </div>
    ${own.loading && !own.data
      ? html`<${Loading} minHeight=${40} label="Loading…" />`
      : cards.length
        ? html`<ul class="xr-own-list">
            ${cards.map(
              (c) => html`<li key=${c.id} class="xr-own-row">
                <span class="xr-own-name">${c.name || c.id}</span>
                <span class="small muted">${classLabel(c.class)}</span>
                <span class="xr-own-actions">
                  <${IconButton} icon="pencil" size="sm" label=${`Edit ${c.name || c.id}`} href=${disabled ? undefined : `${base}/${enc(c.id)}/edit`} disabled=${disabled} />
                  <${IconButton} icon="trash-2" size="sm" label=${`Remove ${c.name || c.id}`} disabled=${disabled} onClick=${() => setRemoving(c)} />
                </span>
              </li>`,
            )}
          </ul>`
        : html`<p class="small muted">Add your own block to the design space.</p>`}
    ${needs.length ? html`<p class="small muted">Needed: ${needs.join(", ")}<${InfoTip} text=${NEEDS_TIP} /></p>` : null}
    <${RemoveDialog}
      open=${!!removing}
      kind="pe_card"
      id=${removing && removing.id}
      name=${removing && removing.name}
      onClose=${() => setRemoving(null)}
      onDone=${() => {
        setRemoving(null);
        own.reload();
      }}
    />
  </section>`;
}

// ------------------------------------------------------------------------------------------------ results
export function WithYourIP({ study, hrefFor, units }) {
  const own = useOwnCards(study.scenario);
  const cards = own.data || [];
  const best = useWithOwnIP(study.use_case, study.scenario, cards);
  if (!cards.length) return null;
  const rows = best.data || [];
  const names = cards.map((c) => c.name || c.id).join(", ");
  const metric = (k, label) => ({ key: k, label, align: "right", nowrap: true, render: (p) => fmtMetric(k, (p.metrics || {})[k], units || {}) });
  return html`<section class="card xr-own" aria-labelledby="xr-with-title">
    <div class="xr-own-head">
      <h2 class="xr-own-title" id="xr-with-title">With your IP <span class="muted">· ${names}</span></h2>
    </div>
    ${best.loading && !best.data
      ? html`<${Loading} minHeight=${40} label="Loading…" />`
      : !rows.length
        ? html`<p class="small">No explored design uses it.</p>`
        : html`${rows.some((p) => p.feasible) ? null : html`<p class="small mb-8">None meets every requirement.</p>`}
            <${Table}
              dense
              rows=${rows}
              rowKey="id"
              ariaLabel="Best designs with your IP"
              columns=${[
                { key: "rank", label: "Rank", align: "right", render: (p) => (p.rank ? `#${p.rank}` : "–") },
                {
                  key: "name",
                  label: "Design",
                  render: (p) => html`<div class="stack gap-2"><a href=${hrefFor("diagram", [p.id])}>${p.name || p.id}</a>${p.variant ? html`<span class="small muted">${p.variant}</span>` : null}</div>`,
                },
                { key: "feasible", label: "Feasible", render: (p) => html`<${Verdict} ok=${p.feasible} okText="Yes" badText="No" />` },
                metric("latency_ms", "Latency"),
                metric("power_mw", "Power"),
                metric("area_mm2", "Area"),
              ]}
            />`}
  </section>`;
}
