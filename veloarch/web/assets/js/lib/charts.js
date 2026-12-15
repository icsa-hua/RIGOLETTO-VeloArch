/**
 * Charts: Apache ECharts (SVG renderer, loaded on first use) wrapped for the monochrome design system.
 *
 *   <${Chart} option=${opt} height=${320} ariaLabel="Latency per model" table=${{ columns, rows }} />
 *
 * The wrapper enforces the chart rules, so page code writes plain ECharts options:
 *   - series identity by grey step + marker shape + line dash, never by hue (assigned in series order, or by a
 *     series' `identity` index; a series with its own colour keeps it). At most 4 series per chart: fold the rest
 *     into "Other" or facet into several charts.
 *   - a chart with a single bar series draws it in the second grey step (no large solid black areas)
 *   - lines 2 px; markers ≥ 8 px with a 2 px ring in the surface colour; bars ≤ 24 px thick with a 4 px rounded
 *     data end and a small surface gap between neighbours
 *   - hairline solid grid in --border, axis text in --text-3, compact SI tick labels on value and log axes
 *   - one grid per chart: `option.grid` must be an object (an array of grids is replaced by the default grid);
 *     draw two aligned charts side by side instead of a multi-grid option
 *   - a legend whenever there are 2 or more series, drawn in HTML above the plot (it wraps; a click shows or hides
 *     the series); legend: false hides it, legend: {data: [names]} orders it, series.legendHidden leaves one out
 *   - the y-axis title (yAxis.name) is shown as a caption above the plot; x-axis titles sit under the tick labels
 *   - one y-axis only (never dual axes); log axes allowed: label them (axis `name`)
 *   - tooltips: value first (strong), series name second, a short line key in the series' grey and dash
 *   - every chart has a table twin: the "Table" toggle shows `table` ({columns, rows} of <Table>)
 *   - re-rendered when the theme changes (option may be a function of the theme: option=${(t) => …})
 *   Extensions read by the wrapper: series.identity (index for grey/shape/dash), xAxis/yAxis.valueFormatter
 *   (full-precision values in tooltips), tooltip.valueFormatter (ECharts' own, also honoured).
 *
 * Exports
 *   Chart{option, height = 320, ariaLabel, table, title, description, events: {click: fn(params, chart), …},
 *         onReady(chart), emptyText, class}   memoise `option` (useMemo): a new object redraws the chart
 *   chartTheme()                → {dark, bg, popover, text, text2, text3, text4, border, borderStrong, muted, font,
 *                                  shadow, steps, symbols, dashes} from the CSS tokens of the current theme
 *   greySteps(dark?)            → the four grey steps (light ["#0a0a0a","#52525b","#a1a1aa","#d4d4d8"],
 *                                  dark ["#fafafa","#a1a1aa","#71717a","#3f3f46"])
 *   symbols, dashes             identity channels in their fixed order
 *   seriesStyle(i, type, theme, {emphasis, horizontal})  style props for identity i ("line" | "bar" | "scatter");
 *                                  emphasis true/false → the "one thing matters" pattern (--text vs --text-4)
 *   rooflinePoints(peak, bandwidth, xMin, xMax)  points of a roofline (FLOP/s over FLOP/B) for a line series
 *   axisSI(unit)                → an axisLabel.formatter with SI prefixes ("4 TFLOP/s", "192 GB/s"); without one,
 *                                  value and log axes show plain numbers below 1,000 and "4G", "1.5T" above
 *   heatStyle(value, min, max)  → inline style of a heat-map table cell (grey ramp, readable text colour)
 *   loadECharts()               → Promise<echarts>
 */
import { html, useEffect, useMemo, useRef, useState } from "./preact.js";
import { fmtNum, fmtSI, isNum } from "./format.js";
import { Segmented, Table, cx } from "./components.js";
import { THEME_EVENT } from "./store.js";

const ECHARTS_URL = "/assets/vendor/echarts.min.js";
const LIGHT_STEPS = ["#0a0a0a", "#52525b", "#a1a1aa", "#d4d4d8"];
const DARK_STEPS = ["#fafafa", "#a1a1aa", "#71717a", "#3f3f46"];
export const symbols = ["circle", "rect", "triangle", "diamond", "pin", "roundRect"];
export const dashes = ["solid", [6, 4], [2, 3], [8, 3, 2, 3]];

let echartsPromise = null;

export function loadECharts() {
  if (window.echarts) return Promise.resolve(window.echarts);
  if (!echartsPromise) {
    echartsPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = ECHARTS_URL;
      script.async = true;
      script.onload = () => (window.echarts ? resolve(window.echarts) : reject(new Error("The chart library did not start.")));
      script.onerror = () => {
        echartsPromise = null;
        script.remove();
        reject(new Error("The chart library could not be loaded. Reload the page to try again."));
      };
      document.head.appendChild(script);
    });
  }
  return echartsPromise;
}

const cssVar = (styles, name) => styles.getPropertyValue(name).trim();

export function greySteps(dark) {
  const isDark = dark === undefined ? chartTheme().dark : dark;
  return isDark ? [...DARK_STEPS] : [...LIGHT_STEPS];
}

export function chartTheme() {
  const s = getComputedStyle(document.documentElement);
  const dark = cssVar(s, "--scheme") === "dark";
  return {
    dark,
    bg: cssVar(s, "--bg") || (dark ? "#0a0a0a" : "#ffffff"),
    popover: cssVar(s, "--surface-pop") || cssVar(s, "--bg"),
    text: cssVar(s, "--text"),
    text2: cssVar(s, "--text-2"),
    text3: cssVar(s, "--text-3"),
    text4: cssVar(s, "--text-4"),
    border: cssVar(s, "--border"),
    borderStrong: cssVar(s, "--border-strong"),
    muted: cssVar(s, "--bg-muted"),
    shadow: cssVar(s, "--shadow-pop"),
    font: cssVar(s, "--font") || "system-ui, sans-serif",
    steps: dark ? DARK_STEPS : LIGHT_STEPS,
    symbols,
    dashes,
  };
}

export function seriesStyle(i, type, theme = chartTheme(), { emphasis = null, horizontal = false } = {}) {
  const color = emphasis === null ? theme.steps[i % theme.steps.length] : emphasis ? theme.text : theme.text4;
  const symbol = symbols[i % symbols.length];
  const dash = dashes[i % dashes.length];
  if (type === "line") {
    return {
      color,
      symbol,
      symbolSize: 10,
      lineStyle: { width: 2, type: dash, color, cap: "round", join: "round" },
      itemStyle: { color, borderColor: theme.bg, borderWidth: 2 },
    };
  }
  if (type === "bar") {
    return {
      color,
      barMaxWidth: 24,
      barGap: "12%",
      itemStyle: { color, borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] },
    };
  }
  if (type === "scatter" || type === "effectScatter") {
    return { color, symbol, symbolSize: 10, itemStyle: { color, borderColor: theme.bg, borderWidth: 2, opacity: 1 } };
  }
  return { color };
}

export function rooflinePoints(peak, bandwidth, xMin, xMax) {
  if (!(peak > 0) || !(bandwidth > 0) || !(xMin > 0) || !(xMax > xMin)) return [];
  const ridge = peak / bandwidth;
  const points = [[xMin, Math.min(peak, bandwidth * xMin)]];
  if (ridge > xMin && ridge < xMax) points.push([ridge, peak]);
  points.push([xMax, Math.min(peak, bandwidth * xMax)]);
  return points;
}

export const axisSI = (unit = "") => (value) => (unit ? fmtSI(value, unit, 3) : compactTick(value));

/** Default tick labels of value and log axes: plain numbers below 1,000, SI prefixes above ("4G", "1.5T"). */
const compactTick = (value) => (Math.abs(value) >= 1000 ? fmtSI(value, "", 3).replace(" ", "") : fmtNum(value, 3));

export function heatStyle(value, min = 0, max = 1) {
  if (!isNum(value)) return "";
  const t = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  const share = Math.round(6 + t * 82);
  return `background:color-mix(in srgb, var(--text) ${share}%, var(--bg));color:${share > 48 ? "var(--bg)" : "var(--text)"}`;
}

// ------------------------------------------------------------------------------------------------ option theming
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function merge(base, over) {
  if (!isObject(base) || !isObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObject(v) && isObject(base[k]) ? merge(base[k], v) : v;
  return out;
}

const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function themeAxis(axis, t) {
  const category = axis.type === "category" || axis.type === "time";
  const numeric = !category;
  const defaults = {
    axisLine: { show: category, lineStyle: { color: t.borderStrong, width: 1 } },
    axisTick: { show: false },
    axisLabel: { color: t.text3, fontSize: 11, margin: 10, hideOverlap: true, fontFamily: t.font },
    splitLine: { show: numeric, lineStyle: { color: t.border, width: 1, type: "solid" } },
    minorTick: { show: false },
    minorSplitLine: { show: false },
    nameTextStyle: { color: t.text3, fontSize: 11, fontFamily: t.font },
  };
  if (numeric && !(axis.axisLabel && axis.axisLabel.formatter)) defaults.axisLabel.formatter = compactTick;
  return merge(defaults, axis);
}

const hasOwnColor = (s) => !!(s.color || (s.itemStyle && s.itemStyle.color) || (s.lineStyle && s.lineStyle.color));

function dashArray(type) {
  if (Array.isArray(type)) return type.join(" ");
  if (type === "dashed") return "5 4";
  if (type === "dotted") return "1.5 3";
  return "";
}

function lineKey(color, dash) {
  const d = dash ? ` stroke-dasharray="${escapeHtml(dash)}"` : "";
  return `<svg class="ct-key" width="16" height="8" aria-hidden="true"><line x1="1" y1="4" x2="15" y2="4" stroke="${escapeHtml(color)}" stroke-width="2" stroke-linecap="round"${d}/></svg>`;
}

function makeFormatter(styled, t, { trigger, horizontal, valueFormatter }) {
  const xAxis = asList(styled.xAxis)[0] || {};
  const yAxis = asList(styled.yAxis)[0] || {};
  const fmtFor = (axis) => axis.valueFormatter || (typeof axis.axisLabel?.formatter === "function" ? axis.axisLabel.formatter : fmtNum);
  const valueFmt = valueFormatter || fmtFor(horizontal ? xAxis : yAxis);
  const keyOf = (p) => {
    const s = styled.series[p.seriesIndex] || {};
    const color = (s.lineStyle && s.lineStyle.color) || (typeof p.color === "string" ? p.color : t.text);
    return lineKey(color, s.type === "line" ? dashArray(s.lineStyle && s.lineStyle.type) : "");
  };
  if (trigger === "axis") {
    return (params) => {
      const list = asList(params).filter((p) => p && p.seriesName !== undefined);
      if (!list.length) return "";
      const head = list[0].axisValueLabel ?? list[0].name ?? "";
      const rows = list
        .map((p) => {
          let v = p.value;
          if (Array.isArray(v)) v = horizontal ? v[0] : v[v.length - 1];
          else if (isObject(v)) v = v.value;
          return `<div class="ct-row">${keyOf(p)}<span class="ct-val">${escapeHtml(valueFmt(v))}</span><span class="ct-name">${escapeHtml(p.seriesName)}</span></div>`;
        })
        .join("");
      return `<div class="ct"><div class="ct-head">${escapeHtml(head)}</div>${rows}</div>`;
    };
  }
  return (p) => {
    if (!p) return "";
    const s = styled.series[p.seriesIndex] || {};
    const v = Array.isArray(p.value) ? p.value : [null, p.value];
    const xName = xAxis.name || "x";
    const yName = yAxis.name || yAxis.axisTitle || "y";
    const title = p.name && p.name !== p.seriesName ? p.name : p.seriesName;
    const subtitle = p.name && p.name !== p.seriesName ? p.seriesName : null;
    const rows = [
      `<div class="ct-row">${keyOf(p)}<span class="ct-val">${escapeHtml(fmtFor(yAxis)(v[1]))}</span><span class="ct-name">${escapeHtml(yName)}</span></div>`,
    ];
    if (v[0] !== null && v[0] !== undefined && s.type !== "pie") {
      rows.push(`<div class="ct-row"><span class="ct-key" style="width:16px"></span><span class="ct-val">${escapeHtml(fmtFor(xAxis)(v[0]))}</span><span class="ct-name">${escapeHtml(xName)}</span></div>`);
    }
    return `<div class="ct"><div class="ct-head">${escapeHtml(title)}${subtitle ? ` · ${escapeHtml(subtitle)}` : ""}</div>${rows.join("")}</div>`;
  };
}

function themed(option, t) {
  const o = { ...option };
  const xAxes = asList(option.xAxis).map((a) => themeAxis(a, t));
  const yAxes = asList(option.yAxis).map((a) => themeAxis(a, t));
  const horizontal = yAxes.length > 0 && yAxes[0].type === "category";
  const list = asList(option.series);
  // a lone bar series is drawn in the second grey step: no large solid black (or white, in dark) areas
  const loneBar = list.length === 1 && list[0].type === "bar";
  const series = list.map((s, i) => {
    let styled = s;
    if (!hasOwnColor(s)) styled = merge(seriesStyle(s.identity ?? (loneBar ? 1 : i), s.type, t, { horizontal }), s);
    else if (s.type === "bar") styled = merge({ barMaxWidth: 24, itemStyle: { borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] } }, s);
    if (styled.label && styled.label.show && !styled.label.color) styled = merge(styled, { label: { color: t.text2, fontSize: 11, fontFamily: t.font } });
    if (styled.endLabel && styled.endLabel.show && !styled.endLabel.color) styled = merge(styled, { endLabel: { color: t.text2, fontSize: 11, fontFamily: t.font } });
    return styled;
  });
  const hasCategory = [...xAxes, ...yAxes].some((a) => a.type === "category" || a.type === "time");
  const trigger = (option.tooltip && option.tooltip.trigger) || (hasCategory && series.every((s) => s.type === "line" || s.type === "bar") ? "axis" : "item");

  // The first y-axis title is shown as an HTML caption above the plot (never clipped, never on top of the
  // legend); x-axis titles go under the tick labels, centred, with room reserved for them.
  const yTitleAxis = yAxes[0];
  const yTitle = yTitleAxis && yTitleAxis.name && !["middle", "center"].includes(yTitleAxis.nameLocation) ? yTitleAxis.name : null;
  if (yTitle) yAxes[0] = { ...yTitleAxis, name: undefined, axisTitle: yTitle };
  let xTitled = false;
  xAxes.forEach((axis, i) => {
    if (!axis.name) return;
    xTitled = true;
    xAxes[i] = merge({ nameLocation: "middle", nameGap: 32 }, axis);
  });
  if (xAxes.length) o.xAxis = Array.isArray(option.xAxis) ? xAxes : xAxes[0];
  if (yAxes.length) o.yAxis = Array.isArray(option.yAxis) ? yAxes : yAxes[0];
  o.series = series;
  o.backgroundColor = "transparent";
  o.animation = option.animation ?? false;
  o.textStyle = merge({ fontFamily: t.font, color: t.text3, fontSize: 12 }, option.textStyle || {});
  o.aria = merge({ enabled: false }, option.aria || {});
  o.grid = merge({ left: 4, right: 20, top: 12, bottom: xTitled ? 26 : 4, containLabel: true }, isObject(option.grid) ? option.grid : {});

  // The legend is drawn in HTML by <Chart> (it wraps instead of paging); ECharts keeps a hidden legend so that
  // series can still be switched on and off.
  const named = series.filter((s) => s.name !== undefined && s.name !== null && s.name !== "" && !s.legendHidden);
  const userLegend = option.legend;
  const legendShown = userLegend === false ? false : isObject(userLegend) && userLegend.show !== undefined ? !!userLegend.show : named.length >= 2;
  const order = isObject(userLegend) && Array.isArray(userLegend.data) ? userLegend.data.map((d) => (isObject(d) ? d.name : d)) : null;
  const seen = new Set();
  const legendItems = [];
  for (const s of named) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    legendItems.push({
      name: String(s.name),
      type: s.type,
      color: (s.lineStyle && s.type === "line" && s.lineStyle.color) || (s.itemStyle && s.itemStyle.color) || s.color || t.text,
      dash: s.type === "line" ? dashArray(s.lineStyle && s.lineStyle.type) : "",
      symbol: s.type === "bar" ? "bar" : s.showSymbol === false ? "none" : s.symbol || "circle",
    });
  }
  if (order) legendItems.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  o.legend = { show: false, data: legendItems.map((l) => l.name), selectedMode: "multiple" };

  const userTooltip = isObject(option.tooltip) ? option.tooltip : {};
  o.tooltip = merge(
    {
      show: true,
      trigger,
      confine: true,
      backgroundColor: t.popover,
      borderColor: t.border,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: t.text, fontSize: 12, fontFamily: t.font },
      extraCssText: `border-radius:8px;box-shadow:${t.shadow};`,
      axisPointer: {
        type: trigger === "axis" ? (series.some((s) => s.type === "bar") ? "shadow" : "line") : "none",
        lineStyle: { color: t.borderStrong, width: 1, type: "solid" },
        shadowStyle: { color: t.dark ? "rgba(255,255,255,0.04)" : "rgba(10,10,10,0.04)" },
      },
    },
    userTooltip,
  );
  if (!userTooltip.formatter) {
    o.tooltip.formatter = makeFormatter(o, t, { trigger, horizontal, valueFormatter: userTooltip.valueFormatter });
  }
  return { option: o, legend: legendShown ? legendItems : [], yTitle };
}

const SYMBOL_PATHS = {
  rect: "M-3.5 -3.5h7v7h-7z",
  roundRect: "M-2 -3.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1 -1.5 1.5h-4a1.5 1.5 0 0 1 -1.5 -1.5v-4a1.5 1.5 0 0 1 1.5 -1.5z",
  triangle: "M0 -4.2L4.2 3.6H-4.2z",
  diamond: "M0 -4.5L4.5 0L0 4.5L-4.5 0z",
  pin: "M0 4.5C-1.5 2.6 -3.5 0.9 -3.5 -1A3.5 3.5 0 0 1 3.5 -1C3.5 0.9 1.5 2.6 0 4.5z",
};

/** The key of a legend item: a short line with its dash and marker, a bar swatch, or a scatter marker. */
function LegendKey({ item, bg }) {
  const marker = (x) =>
    item.symbol === "none" || item.symbol === "bar"
      ? null
      : item.symbol === "circle" || !SYMBOL_PATHS[item.symbol]
        ? html`<circle cx=${x} cy="6" r="3.6" fill=${item.color} stroke=${bg} stroke-width="1.5" />`
        : html`<path d=${SYMBOL_PATHS[item.symbol]} transform=${`translate(${x} 6)`} fill=${item.color} stroke=${bg} stroke-width="1.2" />`;
  if (item.symbol === "bar") {
    return html`<svg class="legend-key" width="12" height="12" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="2.5" fill=${item.color} /></svg>`;
  }
  if (item.type === "line") {
    return html`<svg class="legend-key" width="24" height="12" aria-hidden="true">
      <line x1="1" y1="6" x2="23" y2="6" stroke=${item.color} stroke-width="2" stroke-linecap="round" stroke-dasharray=${item.dash || undefined} />
      ${marker(12)}
    </svg>`;
  }
  return html`<svg class="legend-key" width="12" height="12" aria-hidden="true">${marker(6)}</svg>`;
}

// ------------------------------------------------------------------------------------------------ component
const VIEW_OPTIONS = [
  { value: "chart", label: "Chart", icon: "chart-line" },
  { value: "table", label: "Table", icon: "table" },
];

export function Chart({ option, height = 320, ariaLabel, table, title, description, events, onReady, emptyText, class: cls }) {
  const el = useRef(null);
  const chart = useRef(null);
  const [view, setView] = useState("chart");
  const [ready, setReady] = useState(!!window.echarts);
  const [loadError, setLoadError] = useState(null);
  const [themeTick, setThemeTick] = useState(0);
  const [hidden, setHidden] = useState(() => new Set());

  useEffect(() => {
    if (window.echarts) return undefined;
    let alive = true;
    loadECharts().then(
      () => alive && setReady(true),
      (err) => alive && setLoadError(err),
    );
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onTheme = () => setThemeTick((n) => n + 1);
    document.addEventListener(THEME_EVENT, onTheme);
    return () => document.removeEventListener(THEME_EVENT, onTheme);
  }, []);

  const theme = useMemo(() => chartTheme(), [themeTick]);
  const built = useMemo(() => {
    if (!option) return null;
    return themed(typeof option === "function" ? option(theme) : option, theme);
  }, [option, theme]);

  useEffect(() => {
    if (!ready || view !== "chart" || !el.current) return undefined;
    const instance = window.echarts.init(el.current, null, { renderer: "svg" });
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(el.current);
    if (onReady) onReady(instance);
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, [ready, view]);

  useEffect(() => {
    const instance = chart.current;
    if (!instance || !built) return;
    const selected = Object.fromEntries(built.legend.map((l) => [l.name, !hidden.has(l.name)]));
    instance.setOption({ ...built.option, legend: { ...built.option.legend, selected } }, { notMerge: true });
  }, [ready, view, built]);

  // event handlers are read through a ref: a new `events` object on every render does not redraw the chart
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const eventNames = Object.keys(events || {}).sort().join(",");
  useEffect(() => {
    const instance = chart.current;
    if (!instance || !eventNames) return undefined;
    const bound = eventNames.split(",").map((name) => [name, (params) => {
      const handler = eventsRef.current && eventsRef.current[name];
      if (handler) handler(params, instance);
    }]);
    bound.forEach(([name, fn]) => instance.on(name, fn));
    return () => bound.forEach(([name, fn]) => instance.off(name, fn));
  }, [ready, view, eventNames]);

  const toggleSeries = (name) => {
    const next = new Set(hidden);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setHidden(next);
    if (chart.current) chart.current.dispatchAction({ type: "legendToggleSelect", name });
  };

  const label = ariaLabel || title || "Chart";
  const hasTable = table && Array.isArray(table.columns) && Array.isArray(table.rows);
  const yTitle = built && built.yTitle;
  const legend = (built && built.legend) || [];
  const showChart = view === "chart" || !hasTable;
  const headTitle = title;
  const toggle = hasTable ? html`<${Segmented} size="sm" value=${view} onChange=${setView} options=${VIEW_OPTIONS} ariaLabel="Show as" />` : null;
  return html`<div class=${cx("chart", cls)}>
    ${headTitle || description || toggle || yTitle
      ? html`<div class="chart-head">
          <div class="chart-titles">
            ${headTitle ? html`<div class="chart-title">${headTitle}</div>` : null}
            ${description ? html`<div class="chart-desc">${description}</div>` : null}
            ${!headTitle && !description && yTitle && showChart ? html`<div class="chart-axis-title">${yTitle}</div>` : null}
          </div>
          ${toggle}
        </div>`
      : null}
    ${showChart
      ? html`
          ${(headTitle || description) && yTitle ? html`<div class="chart-axis-title">${yTitle}</div>` : null}
          ${legend.length
            ? html`<div class="chart-legend" role="group" aria-label="Series (select to show or hide)">
                ${legend.map(
                  (item) => html`<button
                    key=${item.name}
                    type="button"
                    class="legend-item"
                    aria-pressed=${hidden.has(item.name) ? "false" : "true"}
                    onClick=${() => toggleSeries(item.name)}
                  ><${LegendKey} item=${item} bg=${theme.bg} /><span>${item.name}</span></button>`,
                )}
              </div>`
            : null}
          <div class="chart-canvas" style=${`height:${height}px`} role="img" aria-label=${hasTable ? `${label}. The Table view lists the values.` : label}>
            <div ref=${el} style="width:100%;height:100%"></div>
            ${loadError
              ? html`<div class="chart-placeholder">${loadError.message}</div>`
              : !ready
                ? html`<div class="chart-placeholder"><span class="spinner" aria-hidden="true"></span></div>`
                : null}
          </div>`
      : html`<${Table}
          columns=${table.columns}
          rows=${table.rows}
          rowKey=${table.rowKey || ((r, i) => i)}
          dense
          stickyHeader
          maxHeight=${Math.max(height, 200)}
          empty=${emptyText}
          ariaLabel=${label}
        />`}
  </div>`;
}
