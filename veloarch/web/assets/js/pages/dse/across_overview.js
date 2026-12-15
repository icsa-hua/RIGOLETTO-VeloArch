/**
 * Library › Across use cases › Overview: the fit matrix (use case × architecture) and the drill-down of one cell
 * (margins, failed hard filters, explanation, the smallest change that makes it fit, functions in hardware and
 * software). Data: GET /api/fit/matrix, GET /api/fit/architecture, POST /api/fit of the exploration engine.
 */
import { html, useEffect, useRef, useState } from "../../lib/preact.js";
import { air, withScenario } from "../../lib/api.js";
import { href, setQuery } from "../../lib/router.js";
import { DASH, plural } from "../../lib/format.js";
import { Plain, TrustChip, plain } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Details,
  Drawer,
  EmptyState,
  ErrorPanel,
  Icon,
  KeyValue,
  Loading,
  Section,
  Spinner,
  Stat,
  Table,
  IconButton,
  InfoTip,
  cx,
} from "../../lib/components.js";
import {
  SlowState,
  StatusLegend,
  StatusMark,
  UcName,
  constraintLabel,
  durationText,
  fmtMargin,
  fmtScore,
  fmtValue,
  getArchitecture,
  sentence,
  statusOf,
  useNow,
  useProfile,
  useShared,
} from "./across_common.js";

const colKey = (c) => `${c.source}:${c.source_id}`;

export function columnSource(c) {
  if (c.source === "uc") return `Best for ${c.source_id}`;
  if (c.source === "example") return "Example";
  return "Saved";
}

/** The column's short name; examples drop the "Example:" lead-in that their caption already says. */
export function columnName(c) {
  const name = c.short_name || c.name || c.id;
  return c.source === "example" ? name.replace(/^example\s*[:·-]\s*/i, "") : name;
}

const builderHref = (base, c) => href(`${base}/builder`, { from: colKey(c) });

// ------------------------------------------------------------------------------------------------ matrix
function MatrixTable({ data, ucs, picked, onPick, base }) {
  const { columns, rows } = data;
  const fitsPerColumn = columns.map((_, i) => rows.filter((r) => r.cells[i] && r.cells[i].status === "fits").length);
  return html`<div class="table-wrap across-matrix-wrap">
    <table class="table across-matrix" aria-label="Fit of each architecture on each use case">
      <thead>
        <tr>
          <th scope="col" class="across-corner">Use case</th>
          ${columns.map(
            (c) => html`<th key=${colKey(c)} scope="col" class="across-col">
              <div class="across-col-head">
                <span class="across-col-source">${columnSource(c)}</span>
                <span class="across-col-name" data-tip=${[c.name !== columnName(c) ? c.name : null, c.variant].filter(Boolean).join(" · ") || undefined}>${columnName(c)}</span>
                <${IconButton}
                  size="sm"
                  icon="pencil-ruler"
                  class="across-col-link"
                  href=${builderHref(base, c)}
                  label=${`Open “${columnName(c)}” in the builder`}
                />
              </div>
            </th>`,
          )}
        </tr>
      </thead>
      <tbody>
        ${rows.map(
          (r) => html`<tr key=${r.uc}>
            <th scope="row" class="across-rowhead"><${UcName} uc=${r.uc} ucs=${ucs} /></th>
            ${r.cells.map((cell, i) => {
              const c = columns[i];
              const st = statusOf(cell.status);
              const own = c.source === "uc" && c.source_id === r.uc;
              const isPicked = picked && picked.uc === r.uc && picked.arch === colKey(c);
              const label = `${r.uc} with ${columnName(c)}: ${st.label.toLowerCase()}, fit ${fmtScore(cell.fit_score)}${cell.passes ? "" : `, margin score ${fmtScore(cell.margin_score)}`}${own ? " (its own best design)" : ""}`;
              return html`<td
                key=${colKey(c)}
                class=${cx("across-cell", cell.status === "fits" ? "is-fits" : cell.status === "partial" ? "is-partial" : "is-nofit", own && "is-own", isPicked && "is-picked")}
              >
                <button type="button" class="across-cell-btn" aria-label=${label} aria-pressed=${isPicked ? "true" : "false"} data-tip=${st.long} onClick=${() => onPick(r.uc, c)}>
                  <${Icon} name=${st.icon} size=${14} />
                  <span class="across-cell-score">${fmtScore(cell.fit_score)}</span>
                  ${cell.passes ? null : html`<span class="across-cell-margin">(${fmtScore(cell.margin_score)})</span>`}
                </button>
              </td>`;
            })}
          </tr>`,
        )}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" class="across-rowhead across-foot-label">Fits</th>
          ${columns.map((c, i) => html`<td key=${colKey(c)} class="across-foot">${fitsPerColumn[i]} of ${rows.length}</td>`)}
        </tr>
      </tfoot>
    </table>
  </div>`;
}

function Summary({ data }) {
  const { columns, rows } = data;
  const counts = { uc: 0, example: 0, scenario: 0 };
  columns.forEach((c) => {
    counts[c.source] = (counts[c.source] || 0) + 1;
  });
  let best = -1;
  let bestFits = -1;
  columns.forEach((c, i) => {
    const n = rows.filter((r) => r.cells[i] && r.cells[i].status === "fits").length;
    if (n > bestFits) {
      bestFits = n;
      best = i;
    }
  });
  const parts = [
    counts.uc ? plural(counts.uc, "best design") : null,
    counts.example ? plural(counts.example, "example") : null,
    counts.scenario ? `${counts.scenario} saved` : null,
  ].filter(Boolean);
  return html`<div class="stat-grid">
    <${Stat} label="Use cases" value=${rows.length} icon="target" title="Every use case that can be explored in this scope" />
    <${Stat} label="Architectures" value=${columns.length} icon="cpu" title=${parts.join(" · ")} />
    <${Stat}
      label="Widest fit"
      value=${best >= 0 ? `${bestFits} of ${rows.length}` : DASH}
      icon="grid-3x3"
      title=${best >= 0 ? columnName(columns[best]) : undefined}
    />
  </div>`;
}

function Skipped({ data }) {
  const skipped = data.skipped || [];
  const skippedUcs = Object.entries(data.skipped_ucs || {});
  if (!skipped.length && !skippedUcs.length) return null;
  return html`<${Details} summary="Left out of the matrix" meta=${String(skipped.length + skippedUcs.length)}>
    <div class="stack gap-8 small">
      ${skippedUcs.length
        ? html`<ul class="across-list">
            ${skippedUcs.map(([uc, reasons]) => html`<li key=${uc}><b>${uc}</b>: ${(Array.isArray(reasons) ? reasons : [reasons]).map((x) => plain(String(x))).join("; ")}</li>`)}
          </ul>`
        : null}
      ${skipped.length
        ? html`<p>${plural(skipped.length, "example architecture")} ${skipped.length === 1 ? "uses" : "use"} IP cards hidden in this scope.</p>`
        : null}
    </div>
  </${Details}>`;
}

// ------------------------------------------------------------------------------------------------ drill-down
function MarginsTable({ margins }) {
  const columns = [
    { key: "constraint", label: "Requirement", render: (m) => constraintLabel(m.constraint), sortable: true, sortValue: (m) => constraintLabel(m.constraint) },
    { key: "value", label: "Value", align: "right", render: (m) => fmtValue(m.value, m.unit) },
    { key: "limit", label: "Limit", align: "right", render: (m) => fmtValue(m.limit, m.unit) },
    {
      key: "margin",
      label: "Margin",
      align: "right",
      sortable: true,
      sortValue: (m) => m.relative_margin,
      title: "Positive: inside the limit. Negative: over the limit.",
      render: (m) =>
        m.relative_margin < 0
          ? html`<span class="across-over"><${Icon} name="circle-x" size=${13} />${fmtMargin(m.relative_margin)}</span>`
          : fmtMargin(m.relative_margin),
    },
    { key: "weight", label: "Weight", align: "right", sortable: true, sortValue: (m) => m.weight, render: (m) => (m.weight === null || m.weight === undefined ? null : fmtScore(m.weight)), title: "How much the requirement counts in the fit score" },
  ];
  return html`<${Table} dense columns=${columns} rows=${margins || []} rowKey="constraint" empty="No margins were reported." ariaLabel="Margins" />`;
}

function FunctionList({ title, items }) {
  return html`<div class="stack gap-6">
    <h4>${title}</h4>
    ${(items || []).length
      ? html`<div class="across-chips">${items.map((f) => html`<${Badge} key=${f} mono size="sm">${f}</${Badge}>`)}</div>`
      : html`<span class="small muted">None</span>`}
  </div>`;
}

function CellDetail({ uc, column, cell, scenario, rev, profile, ucs }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const [minimal, setMinimal] = useState({ state: "idle" });
  const [attempt, setAttempt] = useState(0);
  const [minimalAttempt, setMinimalAttempt] = useState(0);
  const seq = useRef(0);
  const archRef = useRef(null);
  const started = useRef(Date.now());

  // margins first (fast), then the minimal change (can take minutes); a later click never shows an earlier answer
  useEffect(() => {
    const mine = ++seq.current;
    started.current = Date.now();
    setDetail(null);
    setError(null);
    setMinimal({ state: "idle" });
    (async () => {
      try {
        const arch = await getArchitecture(scenario, rev, column.source, column.source_id);
        if (mine !== seq.current) return;
        archRef.current = arch;
        const r = await air.post("/api/fit", { scenario, architecture: arch, ucs: [uc], minimal_change: false });
        if (mine !== seq.current) return;
        const entry = (r.report && r.report.per_uc && r.report.per_uc[0]) || null;
        setDetail(entry);
        if (entry && entry.status !== "fits") setMinimalAttempt((n) => n + 1);
      } catch (err) {
        if (mine === seq.current) setError(err);
      }
    })();
    return () => {
      seq.current += 1;
    };
  }, [uc, colKey(column), scenario, rev, attempt]);

  useEffect(() => {
    if (!minimalAttempt || !archRef.current) return undefined;
    const mine = seq.current;
    setMinimal({ state: "loading", startedAt: Date.now() });
    air
      .post("/api/fit", { scenario, architecture: archRef.current, ucs: [uc], minimal_change: true })
      .then(
        (r) => {
          if (mine !== seq.current) return;
          const entry = (r.report && r.report.per_uc && r.report.per_uc[0]) || {};
          setMinimal({ state: "done", text: entry.minimal_change || null });
        },
        (err) => mine === seq.current && setMinimal({ state: "error", error: err }),
      );
    return undefined;
  }, [minimalAttempt]);

  const shown = detail || cell;
  const now = useNow(!detail && !error);
  const waited = (now - started.current) / 1000;
  return html`<div class="stack gap-20">
    <div class="across-detail-head">
      <${StatusMark} status=${shown.status} />
      <span class="across-detail-score"><span class="muted">Fit score</span> <b>${fmtScore(shown.fit_score)}</b></span>
      ${!cell.passes ? html`<span class="across-detail-score" data-tip="The score of the margins alone, without the hard filters"><span class="muted">Margin score</span> <b>${fmtScore(cell.margin_score)}</b></span>` : null}
    </div>

    ${(shown.failed_filters || []).length
      ? html`<${Callout} kind="warning" title=${`Fails ${plural(shown.failed_filters.length, "hard filter")}`} />`
      : null}

    ${error
      ? html`<${ErrorPanel} title="The details could not be computed" error=${error} onRetry=${() => setAttempt((n) => n + 1)} />`
      : !detail
        ? waited > 4
          ? html`<${SlowState}
              title="Computing the details"
              stage="Evaluating the architecture on this use case"
              startedAt=${started.current}
              note=${`Takes ${durationText("start", profile)} the first time.`}
            />`
          : html`<${Spinner} label="Computing the margins…" />`
        : html`
            ${detail.status === "fits"
              ? null
              : html`<div class="stack gap-8">
                  <h4>Smallest change that makes it fit</h4>
                  ${minimal.state === "loading"
                    ? html`<${SlowState}
                        title="Searching the smallest change"
                        stage="Trying combinations of changes"
                        startedAt=${minimal.startedAt}
                        note=${`Takes ${durationText("minimal", profile)}.`}
                      />`
                    : minimal.state === "error"
                      ? html`<${ErrorPanel} title="The search failed" error=${minimal.error} onRetry=${() => setMinimalAttempt((n) => n + 1)} />`
                      : minimal.state === "done"
                        ? minimal.text
                          ? html`<div class="across-change"><${Icon} name="wand-sparkles" size=${16} /><p data-tip=${plain(minimal.text) !== minimal.text ? minimal.text : undefined}>${sentence(minimal.text)}</p></div>`
                          : html`<p class="small muted">No small change makes it fit.</p>`
                        : null}
                </div>`}
            <div class="stack gap-8">
              <h4>Margins</h4>
              <${MarginsTable} margins=${detail.margins} />
            </div>
            <div>
              ${(shown.failed_filters || []).length
                ? html`<${Details} summary="Failed hard filters">
                    <ul class="across-list">${shown.failed_filters.map((f, i) => html`<li key=${i}><${Plain} t=${f} /></li>`)}</ul>
                  </${Details}>`
                : null}
              ${shown.explanation ? html`<${Details} summary="Why"><${Plain} tag="p" class="across-text" t=${shown.explanation} /></${Details}>` : null}
              <${Details} summary="Functions in hardware and software">
                <div class="grid-2">
                  <${FunctionList} title="In hardware" items=${detail.functions_in_hardware} />
                  <${FunctionList} title="In software" items=${detail.functions_in_software} />
                </div>
              </${Details}>
              ${detail.trust ? html`<${Details} summary="Trust"><${TrustChip} trust=${detail.trust} /></${Details}>` : null}
            </div>
          `}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ page part
export function Overview({ scenario, rev, base, query, ucs }) {
  const profile = useProfile();
  const matrix = useShared(
    `matrix|${scenario}|${rev}`,
    () => air.get(withScenario("/api/fit/matrix", scenario)),
    { group: `matrix|${scenario}` },
  );
  const data = matrix.data;
  const picked = query.get("uc") && query.get("arch") ? { uc: query.get("uc"), arch: query.get("arch") } : null;
  const pickedCol = picked && data ? data.columns.findIndex((c) => colKey(c) === picked.arch) : -1;
  const pickedRow = picked && data ? data.rows.find((r) => r.uc === picked.uc) : null;
  const open = pickedCol >= 0 && !!pickedRow;
  const column = open ? data.columns[pickedCol] : null;
  const cell = open ? pickedRow.cells[pickedCol] : null;
  const close = () => setQuery({ uc: null, arch: null });
  const pick = (uc, c) => setQuery({ uc, arch: colKey(c) });

  const intro = html`<${Section}
    title=${html`Fit matrix<${InfoTip} text="How well each architecture (column) serves each use case (row). Select a cell for the margins and the smallest change that would make it fit." />`}
    actions=${html`
      <${IconButton} size="sm" icon="refresh-cw" disabled=${matrix.loading} onClick=${() => matrix.reload()} label="Refresh" />
      <${Button} size="sm" icon="pencil-ruler" href=${`#${base}/builder`}>Open builder</${Button}>
    `}
  />`;

  if (!data && matrix.error) {
    return html`${intro}<${ErrorPanel} title="The fit matrix could not be computed" error=${matrix.error} onRetry=${() => matrix.reload()} />`;
  }
  if (!data) {
    return html`${intro}
      <${SlowState}
        title="Computing the fit matrix"
        stage="Evaluating every architecture on every use case"
        startedAt=${matrix.startedAt}
        note=${`The first time takes ${durationText("matrix", profile)}; it continues if you leave.`}
      />`;
  }
  if (!data.rows.length) {
    return html`${intro}
      <${EmptyState}
        icon="grid-3x3"
        title="No explorable use case"
        action=${html`<${Button} href="#/library/usecases" icon="target">Open use cases</${Button}>`}
      />
      <div class="mt-16"><${Skipped} data=${data} /></div>`;
  }
  return html`${intro}
    <div class="stack gap-16">
      <${Summary} data=${data} />
      <${Skipped} data=${data} />
      <div class="across-matrix-legend row row-wrap gap-8">
        <${StatusLegend} />
        <${InfoTip} text="Scores run from 0 to 1. In brackets: the margin score when a hard filter fails. Shaded: the use case's own best design. Every number rests on assumed or estimated parameters." />
      </div>
      <${Loading} loading=${matrix.loading}>
        <${MatrixTable} data=${data} ucs=${ucs} picked=${picked} onPick=${pick} base=${base} />
      </${Loading}>
    </div>
    <${Drawer}
      open=${open}
      width=${620}
      title=${open ? html`<span class="across-drawer-title"><span>${pickedRow.uc}</span><span class="muted"> with </span><span>${columnName(column)}</span></span>` : ""}
      onClose=${close}
      footer=${open
        ? html`<${Button} variant="ghost" icon="target" href=${`#/library/usecases/${encodeURIComponent(pickedRow.uc)}`}>Use case</${Button}>
            <${Button} icon="pencil-ruler" href=${builderHref(base, column)}>Open in builder</${Button}>
            <${Button} variant="primary" onClick=${close}>Close</${Button}>`
        : null}
    >
      ${open
        ? html`<div class="stack gap-16">
            <p class="small muted"><${UcName} uc=${pickedRow.uc} ucs=${ucs} inline /> · ${columnSource(column)}${column.variant ? ` · ${column.variant}` : ""}</p>
            <${CellDetail} key=${`${pickedRow.uc}|${colKey(column)}`} uc=${pickedRow.uc} column=${column} cell=${cell} scenario=${scenario} rev=${rev} profile=${profile} ucs=${ucs} />
          </div>`
        : null}
    </${Drawer}>`;
}

