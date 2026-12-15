/**
 * Shared pieces of the use-case pages (library use cases, the use-case wizard and study step 3). Everything shown
 * comes from the exploration engine's API at runtime; nothing about any particular use case is written here.
 *
 * Exports
 *   ucHref.{list(), page(uc, tab), create(), copy(uc), edit(uc)}, workloadHref(id), cardHref(id)   addresses
 *   words(key)                 "power_budget_class" → "Power budget class" (generic acronyms in capitals)
 *   valueWords(v)              a constraint value in words: true → "yes", "high_npu_class" → "high NPU"
 *   critLabel(key)             a heat-map criterion key in words
 *   topCriteria(heatmap, n)    the n most important criteria of a use-case list entry [{key, importance}]
 *   keyClasses(profile, n)     the use case's budget / compute classes [{name, label, value, q}] from its constraints
 *   dnnWorkloads(detail)       the workloads of GET /api/ucs/{id} that are neural networks (have layers)
 *   rateText(q), deadlineText(q)   a sourced rate / deadline in words ("30 /s", "33.3 ms")
 *   useUcList()                GET /api/ucs (current data scope) → useApi state
 *   useUcDetails(ids)          GET /api/ucs/{id} for every id, in parallel → {details: {id: detail}, loading}
 *   useAirVocab()              GET /api/vocab (cached) → {data, error}
 *   UcCard{u, detail, href, selectable, selected, disabled, disabledReason, onSelect}   one use case as a compact card
 *   ucMeta(u, detail)          the card's one meta line (power budget · AI compute · workloads)
 *   CritBars{items, max}       compact importance bars (top criteria)
 *   HeatmapPanel{profile}      importance and required level per criterion: two aligned charts + one table twin
 *   ReadyMark{incomplete}      "Ready to explore" / "Incomplete" with the reasons in a tooltip
 *   PlainText{t, class}, plainText(t)   an engine sentence without internal register codes
 */
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { air, withScenario } from "../../lib/api.js";
import { useApi } from "../../lib/api.js";
import { DASH, fmtInt, fmtNum, fmtPct, isNum, plural } from "../../lib/format.js";
import { useScenario } from "../../lib/store.js";
import { Chart } from "../../lib/charts.js";
import { ProvBadge, plain, plainOr } from "../../lib/airchitec.js";
import { Card, Icon, InfoTip, Segmented, Table, cx, useMediaQuery } from "../../lib/components.js";

const enc = encodeURIComponent;

// ------------------------------------------------------------------------------------------------ addresses
export const ucHref = {
  list: () => "#/library/usecases",
  page: (uc, tab = "profile") => `#/library/usecases/${enc(uc)}/${tab}`,
  create: () => "#/library/usecases/new",
  copy: (uc) => `#/library/usecases/new?from=${enc(uc)}`,
  edit: (uc) => `#/library/usecases/${enc(uc)}/edit`,
};
export const workloadHref = (id) => `#/library/workloads/${enc(id)}`;
export const cardHref = (id) => `#/library/cards/${enc(id)}`;

// ------------------------------------------------------------------------------------------------ words
const ACRONYMS = new Set([
  "ai", "npu", "gpu", "cpu", "dnn", "dma", "asil", "os", "isa", "simd", "dram", "ffi", "pqc", "hsm", "trng", "iommu", "ecc",
  "fpu", "soc", "io", "qos", "rtos", "mac", "fir", "qp", "pi", "can", "fd", "uc", "ip", "pe", "l2", "sram", "ml", "rf",
]);

function wordList(text) {
  return String(text ?? "")
    .replace(/[_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w));
}

export function words(key) {
  const list = wordList(key);
  if (!list.length) return "";
  const first = list[0];
  list[0] = first === first.toUpperCase() ? first : first.charAt(0).toUpperCase() + first.slice(1);
  return list.join(" ");
}

export function valueWords(v) {
  if (v === true) return "yes";
  if (v === false) return "no";
  if (v === null || v === undefined || v === "") return DASH;
  if (typeof v === "number") return fmtNum(v, 4);
  if (Array.isArray(v)) return v.map(valueWords).join(", ");
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${words(k)} ${valueWords(x)}`).join(", ");
  return wordList(String(v).replace(/_class$/, "")).join(" ");
}

export const critLabel = (key) => words(key);

export function topCriteria(heatmap, n = 3) {
  return [...(heatmap || [])]
    .map((h) => ({ key: h.key, importance: isNum(h.importance) ? h.importance : h.importance && h.importance.value }))
    .filter((h) => isNum(h.importance))
    .sort((a, b) => b.importance - a.importance)
    .slice(0, n);
}

// the class constraints that say most about the size of a design: budgets first, then compute
const CLASS_ORDER = ["power", "area", "ai", "compute", "vector", "determinism"];
export function keyClasses(profile, n = 3) {
  const list = ((profile && profile.constraints) || []).filter((c) => /_class$/.test(c.name || "") && c.value);
  const rank = (c) => {
    const i = CLASS_ORDER.findIndex((w) => (c.name || "").startsWith(w));
    return i < 0 ? CLASS_ORDER.length : i;
  };
  const seen = new Set();
  return list
    .sort((a, b) => rank(a) - rank(b))
    .filter((c) => (seen.has(c.name) ? false : seen.add(c.name)))
    .slice(0, n)
    .map((c) => ({ name: c.name, label: words(c.name.replace(/_class$/, "")), value: valueWords(c.value.value), q: c.value }));
}

export const dnnWorkloads = (detail) => ((detail && detail.workloads) || []).filter((w) => (w.layers || 0) > 0);

export function rateText(q) {
  if (!q || !isNum(q.value)) return DASH;
  return `${fmtNum(q.value, 4)} /s`;
}

export function deadlineText(q) {
  if (!q || !isNum(q.value)) return DASH;
  return `${fmtNum(q.value, 4)} ${q.unit && q.unit !== "1" ? q.unit : "ms"}`;
}

// ------------------------------------------------------------------------------------------------ data
export function useUcList() {
  const { scenario, rev, available } = useScenario();
  return useApi(() => air.get(withScenario("/api/ucs", scenario)), [scenario, rev], { enabled: available });
}

/** GET /api/ucs/{id} for every id (in parallel); a failing one is left out. */
export function useUcDetails(ids, scenarioOverride) {
  const { scenario: current, rev, available } = useScenario();
  const scenario = scenarioOverride || current;
  const key = (ids || []).join(",");
  const [state, setState] = useState({ key: null, details: {}, loading: false });
  useEffect(() => {
    if (!available || !key) {
      setState({ key, details: {}, loading: false });
      return undefined;
    }
    let alive = true;
    setState((s) => ({ key, details: s.key === key ? s.details : {}, loading: true }));
    Promise.all(
      key.split(",").map((id) =>
        air.get(withScenario(`/api/ucs/${enc(id)}`, scenario)).then(
          (d) => [id, d],
          () => [id, null],
        ),
      ),
    ).then((pairs) => {
      if (!alive) return;
      setState({ key, details: Object.fromEntries(pairs.filter(([, d]) => d)), loading: false });
    });
    return () => {
      alive = false;
    };
  }, [key, scenario, rev, available]);
  return state;
}

let vocabCache = null;
export function useAirVocab() {
  const [state, setState] = useState({ data: vocabCache, error: null });
  useEffect(() => {
    if (vocabCache) return undefined;
    let alive = true;
    air.get("/api/vocab").then(
      (data) => {
        vocabCache = data;
        if (alive) setState({ data, error: null });
      },
      (error) => alive && setState({ data: null, error }),
    );
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

// ------------------------------------------------------------------------------------------------ small parts
export function ReadyMark({ incomplete, compact }) {
  const reasons = (incomplete || []).map((r) => plainOr(String(r)));
  if (!reasons.length) {
    return html`<span class="status uc-ready"><${Icon} name="circle-check" size=${14} /><span>${compact ? "Ready" : "Ready to explore"}</span></span>`;
  }
  return html`<span class="status status-warning uc-ready" data-tip=${reasons.join("\n")}>
    <${Icon} name="triangle-alert" size=${14} /><span>Incomplete</span>
  </span>`;
}

export function CritBars({ items, max }) {
  const top = max || Math.max(...items.map((i) => i.importance), 0.0001);
  return html`<ul class="crit-bars">
    ${items.map(
      (c) => html`<li key=${c.key}>
        <span class="crit-name truncate" data-tip=${c.label || critLabel(c.key)}>${c.label || critLabel(c.key)}</span>
        <span class="crit-bar" aria-hidden="true"><span style=${`width:${Math.max(4, (c.importance / top) * 100)}%`}></span></span>
        <span class="crit-val num">${fmtPct(c.importance, 1)}</span>
      </li>`,
    )}
  </ul>`;
}

/** The one muted meta line of a use case: its power budget, AI compute class and number of workloads. */
export function ucMeta(u, detail) {
  const classes = detail ? keyClasses(detail.profile, 6) : [];
  const cls = (prefix) => (classes.find((c) => c.name.startsWith(prefix)) || {}).value;
  const power = cls("power");
  const ai = cls("ai");
  const n = (u.workloads || []).length;
  const parts = [power ? `Power: ${power}` : null, ai ? `AI: ${ai}` : null, plural(n, "workload")];
  if (!power && !ai) parts.unshift(u.owner_label || u.owner || null);
  return parts.filter(Boolean).join(" · ");
}

/**
 * One use case as a compact card: title, one muted meta line and, only when it is incomplete, the readiness mark
 * (the rest is on its page).
 * With `href` it is a link; with `selectable` it is a radio option (the parent renders the role="radiogroup"
 * container); otherwise a plain card.
 */
export function UcCard({ u, detail, href, selectable, selected, disabled, disabledReason, onSelect }) {
  const title = u.name || u.id;
  const body = html`
    ${selectable
      ? html`<span class=${cx("uc-card-radio", selected && "is-on")} aria-hidden="true">${selected ? html`<${Icon} name="check" size=${12} />` : null}</span>`
      : null}
    <div class="uc-card-text">
      <div class="uc-card-title">${title}</div>
      <div class="uc-card-meta">${ucMeta(u, detail)}</div>
    </div>
    ${(u.incomplete || []).length ? html`<${ReadyMark} incomplete=${u.incomplete} compact />` : null}`;
  if (href) {
    return html`<a class="uc-card is-link" href=${href} aria-label=${`Open use case ${title}`}>${body}</a>`;
  }
  if (selectable) {
    const pick = () => !disabled && onSelect && onSelect(u.id);
    return html`<div
      class=${cx("uc-card is-option", selected && "is-selected", disabled && "is-disabled")}
      role="radio"
      aria-checked=${selected ? "true" : "false"}
      aria-disabled=${disabled ? "true" : undefined}
      aria-label=${title}
      tabindex=${disabled ? -1 : 0}
      data-tip=${disabled ? disabledReason : undefined}
      onClick=${pick}
      onKeyDown=${(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          pick();
        }
      }}
    >${body}</div>`;
  }
  return html`<div class="uc-card">${body}</div>`;
}

// ------------------------------------------------------------------------------------------------ heat map
const ROW_PX = 22;

export function HeatmapPanel({ profile, title = html`Heat map<${InfoTip} text="How much each criterion counts (importance) and the level the use case asks for. The three most important are emphasised." />`, subtitle }) {
  const [view, setView] = useState("chart");
  const wide = useMediaQuery("(min-width: 1100px)");
  const rows = useMemo(() => {
    const list = (profile && profile.heatmap) || [];
    return [...list]
      .map((h) => ({
        key: h.key,
        index: h.index,
        label: h.label || critLabel(h.key),
        short: critLabel(h.key),
        ends: h.min_label || h.max_label ? `${h.min_label || "0"} → ${h.max_label || "1"}` : "",
        minLabel: h.min_label,
        maxLabel: h.max_label,
        importance: h.importance && isNum(h.importance.value) ? h.importance.value : null,
        position: h.position && isNum(h.position.value) ? h.position.value : null,
        spread: h.spread && isNum(h.spread.value) ? h.spread.value : null,
        weighting: h.weighting && isNum(h.weighting.value) ? h.weighting.value : null,
        q: h,
      }))
      .sort((a, b) => (b.importance ?? -1) - (a.importance ?? -1));
  }, [profile]);

  const height = Math.max(260, rows.length * ROW_PX + 70);
  const cats = useMemo(() => [...rows].reverse(), [rows]);

  const importanceOption = useMemo(
    () => (t) => ({
      grid: { left: 4, right: 56, top: 6, bottom: 30, containLabel: true },
      xAxis: {
        type: "value",
        name: "Importance (share of the total weighting)",
        axisLabel: { formatter: (v) => fmtPct(v, 0) },
        valueFormatter: (v) => fmtPct(v, 1),
      },
      yAxis: { type: "category", data: cats.map((r) => r.short), axisLabel: { width: 170, overflow: "truncate" } },
      tooltip: { valueFormatter: (v) => fmtPct(v, 1) },
      series: [
        {
          name: "Importance",
          type: "bar",
          barMaxWidth: 14,
          data: cats.map((r, i) => ({
            value: r.importance,
            itemStyle: { color: i >= cats.length - 3 ? t.text : t.text4 },
          })),
          label: { show: true, position: "right", formatter: (p) => fmtPct(p.value, 1) },
        },
      ],
    }),
    [cats],
  );

  const positionOption = useMemo(
    () => (t) => ({
      grid: { left: 4, right: 24, top: 6, bottom: 30, containLabel: true },
      xAxis: { type: "value", min: 0, max: 1, interval: 0.25, name: "Required level (0 = low end, 1 = high end of the axis)" },
      yAxis: {
        type: "category",
        data: cats.map((r) => r.short),
        axisLabel: wide ? { show: false } : { width: 170, overflow: "truncate" },
        axisLine: { show: true },
        splitLine: { show: true, lineStyle: { color: t.border, width: 1, type: "solid", opacity: 0.6 } },
      },
      tooltip: {
        trigger: "item",
        formatter: (p) => {
          const r = cats[p.dataIndex];
          if (!r) return "";
          const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
          return `<div class="ct"><div class="ct-head">${esc(r.label)}</div><div class="ct-row"><span class="ct-val">${esc(fmtNum(r.position, 2))}</span><span class="ct-name">required level</span></div><div class="ct-row"><span class="ct-name">${esc(r.ends)}</span></div></div>`;
        },
      },
      series: [
        {
          name: "Required level",
          type: "scatter",
          symbol: "diamond",
          symbolSize: 11,
          data: cats.map((r, i) => (isNum(r.position) ? [r.position, i] : null)),
          itemStyle: { color: t.text, borderColor: t.bg, borderWidth: 2 },
        },
      ],
    }),
    [cats, wide],
  );

  const columns = [
    { key: "rank", label: "#", align: "right", width: 40, render: (r, i) => i + 1 },
    {
      key: "label",
      label: "Criterion",
      render: (r) => html`<div class="stack gap-0"><span>${r.label}</span>${r.ends ? html`<span class="small muted">${r.ends}</span>` : null}</div>`,
    },
    {
      key: "weighting",
      label: "Weighting",
      align: "right",
      sortable: true,
      render: (r) => html`<span class="nowrap num">${isNum(r.weighting) ? fmtNum(r.weighting, 4) : DASH} <${ProvBadge} q=${r.q.weighting} /></span>`,
    },
    {
      key: "importance",
      label: "Importance",
      align: "right",
      sortable: true,
      render: (r) => html`<span class="nowrap num">${fmtPct(r.importance, 1)} <${ProvBadge} q=${r.q.importance} /></span>`,
    },
    {
      key: "position",
      label: "Required level",
      align: "right",
      sortable: true,
      title: "Where the use case sits between the two ends of the axis (0 to 1)",
      render: (r) => html`<span class="nowrap num">${isNum(r.position) ? fmtNum(r.position, 2) : DASH} <${ProvBadge} q=${r.q.position} /></span>`,
    },
    {
      key: "spread",
      label: "Spread",
      align: "right",
      sortable: true,
      title: "How widely the source spreads the level over the axis",
      render: (r) => html`<span class="num">${isNum(r.spread) ? fmtNum(r.spread, 2) : DASH}</span>`,
    },
  ];

  if (!rows.length) return null;
  return html`<${Card}
    title=${title}
    subtitle=${subtitle}
    actions=${html`<${Segmented}
      size="sm"
      value=${view}
      onChange=${setView}
      ariaLabel="Show the heat map as"
      options=${[
        { value: "chart", label: "Chart", icon: "chart-bar" },
        { value: "table", label: "Table", icon: "table" },
      ]}
    />`}
    padded=${view === "chart"}
  >
    ${view === "chart"
      ? html`<div class="heatmap-grid">
          <${Chart} option=${importanceOption} height=${height} ariaLabel="Importance of each criterion, most important first" />
          <${Chart} option=${positionOption} height=${height} ariaLabel="Required level of each criterion between the two ends of its axis" />
        </div>`
      : html`<${Table} columns=${columns} rows=${rows} rowKey="key" dense stickyHeader maxHeight=${560} ariaLabel="Heat map" />`}
  </${Card}>`;
}

/** Plain text of an engine sentence, with internal register codes removed. */
export function PlainText({ t, class: cls }) {
  if (t === null || t === undefined || t === "") return html`<span class="dash">${DASH}</span>`;
  return html`<span class=${cls}>${plainOr(String(t))}</span>`;
}

export const plainText = (t) => (t ? plain(String(t)) : "");

