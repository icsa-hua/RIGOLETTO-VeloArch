/**
 * Shared pieces of the exploration results (study step 4/5 and Library › Explorations). Everything is read at runtime
 * from the exploration engine's API (/airchitec/api/...); this module only names and formats what it returns.
 *
 * Exports
 *   Words
 *     METRIC_KEYS, metricLabel(key), metricUnit(key, units), axisLabel(key, units), fmtMetric(key, value, units),
 *     isShare(key)                        labels and formatting of the engine's metric keys (latency_ms, power_mw, …)
 *     patternLabel(p), PATTERN_ORDER, patternSymbol(p), policyLabel(p), opLabel(v), gatingLabel(v), stageLabel(v),
 *     tierLabel(t), dimLabel(k), dimsText(dims), humanize(key), paramWords(path), paramLabel(path),
 *     fnLabel(fn, workloadNames), withNames(text, {id: name}), readable(text, names, {id: name})
 *                                         readable(): plain() + point names + parameter paths, metric keys and
 *                                         pattern keys in words
 *     sentences(text)                     splits an explanation into sentences
 *     profileName(profile)                "test" → "Quick", "full" → "Full"
 *   Addresses
 *     VIEW_PATH, viewFromPath(path), selFromQuery(query), toggleSel(sel, id)  (at most 3, the oldest dropped)
 *   Data
 *     cached(key, fn, ttlMs), invalidate(prefix)   a small promise cache (tab switches remount the page)
 *     airGet(path, scenario)              air.get with ?scenario=
 *     useAir(path, scenario, {deps, enabled, ttl})  useApi over the cache; reloads when the scenario revision changes
 *     useSummary(uc, scenario)            GET /api/results/<uc>
 *     usePoints(uc, ids, scenario)        GET /api/results/<uc>/points/<pid> for each id → {data: [], loading, error, reload}
 *     usePage(uc, params, scenario)       GET /api/results/<uc>/points?… (server-side filters, sort and paging)
 *     useDefaults()                       GET /api/explore/defaults
 *     useUseCases(scenario)               GET /api/ucs
 *     useRunsList(scenario)               GET /api/results
 *     useWorkloadNames(scenario)          {workload id: name} from GET /api/workloads
 *     ucName(id, ucs)
 *   UI
 *     cleanSvg(svg)                       the engine's diagram with plain text lines (string in, string out)
 *     PointDiagram{svg, narrow, title, filename}   AirDiagram with the narrow layout on small screens
 *     Verdict{ok, okText, badText}         check / cross with words
 *     MetricValue{k, v, units}             formatted metric
 *     Meter{label, value, hint}            a labelled 0..1 meter
 */
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { air, errorMessage, useApi, withScenario } from "../../lib/api.js";
import { DASH, fmtInt, fmtNum, fmtPct, fmtSI, fmtTime, isNum } from "../../lib/format.js";
import { useScenario } from "../../lib/store.js";
import { useSession } from "../../lib/session.js";
import { AirDiagram, named, plain, pointName } from "../../lib/airchitec.js";
import { Icon, Progress, cx, icon, useMediaQuery } from "../../lib/components.js";

// ------------------------------------------------------------------------------------------------ words
const METRIC = {
  score: { label: "Score", short: "Score" },
  latency_ratio: { label: "Latency vs deadline", short: "Latency share" },
  rate_load: { label: "Capacity used", short: "Capacity used" },
  latency_ms: { label: "Latency", short: "Latency" },
  throughput_margin: { label: "Throughput margin", short: "Throughput margin" },
  power_mw: { label: "Power", short: "Power" },
  power_leakage_mw: { label: "Leakage power", short: "Leakage" },
  power_work_mw: { label: "Dynamic power", short: "Dynamic" },
  power_clock_mw: { label: "Idle clock power", short: "Idle clock" },
  area_mm2: { label: "Area", short: "Area" },
  interconnect_load: { label: "Interconnect load", short: "Interconnect" },
  host_core_load: { label: "Host-core load", short: "Host core" },
  interference: { label: "Interference", short: "Interference" },
};
export const METRIC_KEYS = Object.keys(METRIC);
const SHARES = new Set(["latency_ratio", "rate_load", "interconnect_load", "host_core_load", "interference"]);

// generic hardware acronyms, written in capitals when a key is turned into words
const ACRONYMS = new Set(["ai", "aes", "asil", "cmac", "cnn", "cpu", "dma", "dram", "dvfs", "ecc", "fd", "fft", "fpga", "gpu", "hsm", "iommu", "isa", "mac", "macs", "mlp", "mpc", "npu", "pe", "pes", "pqc", "rvv", "sram", "trng", "vpu", "soc", "io", "ip", "uc", "ui"]);

export const humanize = (key) => {
  const words = String(key ?? "").replace(/[_.]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const out = words.map((w) => (ACRONYMS.has(w.toLowerCase()) ? (w.toLowerCase().endsWith("s") && w.length > 2 && ACRONYMS.has(w.toLowerCase().slice(0, -1)) ? `${w.slice(0, -1).toUpperCase()}s` : w.toUpperCase()) : w));
  const first = out[0];
  out[0] = first === first.toUpperCase() ? first : first.charAt(0).toUpperCase() + first.slice(1);
  return out.join(" ");
};

/** "pe_card:GEN_X.compute.frequency" → "compute frequency of GEN_X"; "area_power:area.mm2_per_mac" → "area mm2 per mac". */
export function paramWords(path) {
  const m = /^([a-z][a-z_]*):(.+)$/.exec(String(path || ""));
  if (!m) return String(path || "").replace(/_/g, " ");
  const parts = m[2].split(".").filter(Boolean);
  const words = (list) =>
    list
      .join(" ")
      .replace(/_/g, " ")
      .replace(/\[(\d+)\]/g, " $1")
      .replace(/\bmm2\b/g, "mm²")
      .replace(/\bkib\b/gi, "KiB");
  if ((m[1] === "pe_card" || m[1] === "card" || m[1] === "npu_template") && parts.length > 1) return `${words(parts.slice(1))} of ${parts[0]}`;
  if (m[1] === "platform" && parts.length > 1) return `${words(parts.slice(1))} of the platform`;
  return words(parts);
}

/** A parameter path as a short label: "pe_card:X.compute.frequency" → "Compute frequency of X". */
const acronyms = (text) =>
  String(text)
    .split(" ")
    .map((w) => (!/[_A-Z]/.test(w) && ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w))
    .join(" ");

export function paramLabel(path) {
  const t = acronyms(paramWords(path));
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

/** Replaces whole-word ids (workloads, cards …) by names: {id: name}. */
export function withNames(text, map) {
  if (typeof text !== "string" || !text || !map) return text;
  let t = text;
  const ids = Object.keys(map)
    .filter((id) => id && map[id] && text.includes(id))
    .sort((a, b) => b.length - a.length);
  for (const id of ids) t = t.replace(new RegExp(String.raw`(?<![\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\w-])`, "g"), map[id]);
  return t;
}

export const isShare = (key) => SHARES.has(key);
export const metricLabel = (key, short = false) => (METRIC[key] ? METRIC[key][short ? "short" : "label"] : humanize(key));

export function metricUnit(key, units) {
  if (isShare(key)) return "%";
  if (key === "throughput_margin") return "×";
  const u = units && units[key];
  return u && u !== "1" ? u : "";
}

export function axisLabel(key, units) {
  const u = metricUnit(key, units);
  return u ? `${metricLabel(key)} (${u})` : metricLabel(key);
}

/** A metric value in words: shares as percentages, power with SI prefixes, latency as a time. */
export function fmtMetric(key, v, units) {
  if (!isNum(v)) return DASH;
  if (isShare(key)) return fmtPct(v, v !== 0 && Math.abs(v) < 0.1 ? 1 : 0);
  if (key === "throughput_margin") return `${fmtNum(v, 3)}×`;
  if (key === "score") return fmtNum(v, 3);
  if (key === "latency_ms") return fmtTime(v / 1000);
  if (/_mw$/.test(key)) return fmtSI(v / 1000, "W", 3);
  const u = units && units[key];
  return u && u !== "1" ? `${fmtNum(v, 3)} ${u}` : fmtNum(v, 3);
}

const PATTERN = {
  tightly_coupled: { label: "Tightly coupled", symbol: "circle" },
  hybrid: { label: "Hybrid", symbol: "triangle" },
  decoupled: { label: "Decoupled", symbol: "diamond" },
  in_core: { label: "In-core", symbol: "rect" },
  none: { label: "Core only", symbol: "pin" },
};
export const PATTERN_ORDER = Object.keys(PATTERN);
export const patternLabel = (p) => (p ? (PATTERN[p] ? PATTERN[p].label : humanize(p)) : DASH);
export const patternSymbol = (p) => (PATTERN[p] ? PATTERN[p].symbol : "roundRect");

const POLICY = { load: "Least core load", area: "Least area", fit: "Best fit" };
export const policyLabel = (p) => (p ? POLICY[p] || humanize(p) : DASH);

export function opLabel(v) {
  if (!v) return DASH;
  if (String(v).includes("/")) return "Nominal (mixed)";
  return `${humanize(v)} clock`;
}

const GATING = { unit: "Unit level", pe: "PE level" };
export const gatingLabel = (v) => (v ? String(v).split("/").map((g) => GATING[g] || humanize(g)).join(", ") : DASH);

const STAGE = { nominal: "Nominal space", screen: "Screening", sample: "Sampling", operating: "Operating points" };
export const stageLabel = (v) => (v ? STAGE[v] || humanize(v) : DASH);

const TIER = { partner: "Partner IP", reference: "Reference" };
// partnerWords false (see usePartnerWords): the only partner-type cards are the visitor's own, "reference" says nothing
export const tierLabel = (t, partnerWords = true) =>
  !t ? null : partnerWords ? TIER[t] || humanize(t) : t === "partner" ? "Your IP" : null;

export const dimLabel = (k) => humanize(k);
export const dimsText = (dims) =>
  Object.entries(dims || {})
    .map(([k, v]) => `${dimLabel(k).toLowerCase()} ${v}`)
    .join(" · ");

export const profileName = (p) => (p === "test" ? "Quick" : p === "full" ? "Full" : p ? humanize(p) : DASH);

const METRIC_RX = new RegExp(`\\b(${METRIC_KEYS.join("|")})\\b`, "g");
const PARAM_RX = /\b([a-z][a-z_]*):([A-Za-z][\w-]*(?:\.[\w-]+|\[\d+\])*)/g;
const PATTERN_RX = /\b(tightly_coupled|in_core)\b/g;

const FILE_IN_BRACKETS = /\s*\((?:[\w.-]+\/)+[\w.-]+\.(?:json|ya?ml|csv|md|xlsx|docx)\)/g;
const FILE = /(?:[\w.-]+\/)+[\w.-]+\.(?:json|ya?ml|csv|md|xlsx|docx)\b/g;

/** Engine text for people: register codes and file paths removed, point ids (and `more` ids) replaced by names,
 *  parameter paths, metric keys and pattern keys in words. */
export function readable(text, names, more) {
  if (typeof text !== "string" || !text) return text;
  const p = plain(withNames(named(text, names), more)) || "";
  return p
    .replace(FILE_IN_BRACKETS, "")
    .replace(FILE, (m) => (m.startsWith("config/") ? "the engine's configuration" : "an engine data file"))
    .replace(/\bAIrchitec's\b/g, "the engine's")
    .replace(/\bAIrchitec\b/g, "engine")
    .replace(PARAM_RX, (m, kind, rest) => acronyms(paramWords(`${kind}:${rest}`)))
    .replace(METRIC_RX, (m) => metricLabel(m).toLowerCase())
    .replace(PATTERN_RX, (m) => patternLabel(m).toLowerCase());
}

export function sentences(text) {
  if (!text) return [];
  return String(text)
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ------------------------------------------------------------------------------------------------ addresses
export const VIEW_PATH = {
  recommendation: "recommendation",
  pareto: "alternatives/pareto",
  points: "alternatives/points",
  compare: "alternatives/compare",
  diagram: "details/diagram",
  sensitivity: "details/sensitivity",
  trust: "details/trust",
};

export function viewFromPath(path) {
  const p = String(path || "").replace(/^\/+|\/+$/g, "");
  if (!p || p === "recommendation") return "recommendation";
  if (p === "alternatives") return "pareto";
  if (p === "details") return "diagram";
  const hit = Object.entries(VIEW_PATH).find(([, v]) => v === p);
  if (hit) return hit[0];
  const last = p.split("/").pop();
  return VIEW_PATH[last] ? last : "recommendation";
}

export const selFromQuery = (query) =>
  ((query && query.get("sel")) || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-3);

export const toggleSel = (sel, id) => (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id].slice(-3));

// ------------------------------------------------------------------------------------------------ data
const cache = new Map();

/**
 * The functions no card in the library provides, from a design's notes ("needs an IP: hsm (hsm); no card …"): the
 * human names in the parentheses, deduplicated.
 */
export function openNeeds(notes) {
  const out = [];
  for (const n of Array.isArray(notes) ? notes : []) {
    const m = /^needs an IP:\s*([^(;]*?)\s*(?:\(([^)]+)\))?\s*(?:;|$)/i.exec(String(n));
    const name = m && (m[2] || humanize(m[1].split("/").pop()));
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Without partner IP in the explorations, the engine's sentences about partner IP, its portfolio and reference designs say nothing. */
export const PARTNER_SENTENCE = /partner (?:IP|card)|project IP|reference design/i;

/** Partner-IP wording (portfolio gaps, reference tier, "best with partner IP") only when the server explores partner IP. */
export const usePartnerWords = () => useSession().partner_ips_in_explorations !== false;

export function cached(key, fn, ttlMs = 30000) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = Promise.resolve().then(fn);
  cache.set(key, { promise, at: Date.now() });
  promise.catch(() => {
    if (cache.get(key) && cache.get(key).promise === promise) cache.delete(key);
  });
  return promise;
}

/** Forgets cached answers whose key starts with `prefix` (all when empty), e.g. after an exploration finished. */
export function invalidate(prefix = "") {
  for (const key of [...cache.keys()]) if (!prefix || key.startsWith(prefix)) cache.delete(key);
}

export const airGet = (path, scenario) => air.get(withScenario(path, scenario));

export function useAir(path, scenario, { deps = [], enabled = true, ttl = 30000 } = {}) {
  const sc = useScenario();
  const rev = sc ? sc.rev : 0;
  const available = sc ? sc.available : true;
  const key = `${scenario || ""}|${path}|${rev}`;
  return useApi(() => cached(key, () => airGet(path, scenario), ttl), [key, ...deps], {
    enabled: enabled && available && !!path && !!scenario,
  });
}

const enc = encodeURIComponent;

export const useSummary = (uc, scenario) => useAir(uc ? `/api/results/${enc(uc)}` : null, scenario, { ttl: 60000 });

export function usePage(uc, params, scenario, { enabled = true } = {}) {
  const qs = Object.entries(params || {})
    .filter(([, v]) => v !== "" && v !== false && v !== null && v !== undefined)
    .map(([k, v]) => `${k}=${enc(v === true ? 1 : v)}`)
    .join("&");
  return useAir(uc ? `/api/results/${enc(uc)}/points?${qs}` : null, scenario, { ttl: 60000, enabled });
}

export function usePoints(uc, ids, scenario) {
  const sc = useScenario();
  const rev = sc ? sc.rev : 0;
  const list = (ids || []).filter(Boolean);
  const key = list.join(",");
  const [state, setState] = useState({ loading: !!list.length, data: [], error: null, key: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!uc || !scenario || !list.length) {
      setState({ loading: false, data: [], error: null, key });
      return undefined;
    }
    let alive = true;
    setState((s) => ({ loading: true, data: s.key === key ? s.data : [], error: null, key }));
    Promise.all(
      list.map((id) =>
        cached(`${scenario}|point|${uc}|${id}|${rev}`, () => airGet(`/api/results/${enc(uc)}/points/${enc(id)}`, scenario), 120000),
      ),
    ).then(
      (data) => alive && setState({ loading: false, data, error: null, key }),
      (error) => alive && setState((s) => ({ loading: false, data: s.data, error, key })),
    );
    return () => {
      alive = false;
    };
  }, [uc, key, scenario, rev, tick]);
  const reload = () => {
    invalidate(`${scenario}|point|${uc}|`);
    setTick((t) => t + 1);
  };
  return { ...state, reload };
}

export function useDefaults() {
  const sc = useScenario();
  const available = sc ? sc.available : true;
  return useApi(() => cached("defaults", () => air.get("/api/explore/defaults"), 60000), ["defaults"], { enabled: available });
}

export const useUseCases = (scenario) => useAir("/api/ucs", scenario, { ttl: 20000 });

/** {workload id: name} of the scope (for engine texts that name workloads by id). */
export function useWorkloadNames(scenario) {
  const r = useAir("/api/workloads", scenario, { ttl: 60000 });
  return useMemo(() => Object.fromEntries(((r.data || [])).map((w) => [w.id, w.name || w.id])), [r.data]);
}

/** A required function "wl_x/item" as words: "<workload name>: item"; others humanised. */
export function fnLabel(fn, wl) {
  const s = String(fn || "");
  const i = s.indexOf("/");
  if (i > 0) {
    const head = s.slice(0, i);
    const tail = s.slice(i + 1);
    return `${(wl && wl[head]) || humanize(head)}: ${humanize(tail).toLowerCase() === tail.toLowerCase() ? humanize(tail) : tail}`;
  }
  return humanize(s);
}
export const useRunsList = (scenario) => useAir("/api/results", scenario, { ttl: 5000 });

export function ucName(id, ucs) {
  const u = (ucs || []).find((x) => x.id === id);
  return u && u.name ? u.name : id;
}

/** "Not found" answers of the results endpoints that mean "nothing explored yet" rather than a failure. */
export const isNoRun = (err) => !!err && err.status === 404 && /run/i.test(err.rawMessage || err.message || "");
export const isIncomplete = (err) => !!err && err.status === 422;
export { errorMessage };

// ------------------------------------------------------------------------------------------------ UI
export function cleanSvg(svg) {
  if (!svg || typeof DOMParser === "undefined") return svg;
  try {
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    if (doc.getElementsByTagName("parsererror").length) return svg;
    for (const t of doc.querySelectorAll("text, tspan")) {
      if (t.childElementCount) continue;
      const s = t.textContent;
      const p = plain(s);
      if (p && p !== s) t.textContent = p.replace(/^The /, "");
    }
    return new XMLSerializer().serializeToString(doc.documentElement);
  } catch {
    return svg;
  }
}

export function PointDiagram({ svg, narrow, title = "Block diagram", filename = "architecture.svg", class: cls }) {
  const small = useMediaQuery("(max-width: 719px)");
  const source = small && narrow ? narrow : svg || narrow;
  const clean = useMemo(() => cleanSvg(source), [source]);
  if (!clean) return null;
  return html`<div class=${cx("xr-diagram", cls)}><${AirDiagram} svg=${clean} title=${title} filename=${filename} /></div>`;
}

export function Verdict({ ok, okText = "Feasible", badText = "Not feasible", class: cls }) {
  return ok
    ? html`<span class=${cx("status", cls)}><${Icon} name="circle-check" size=${14} />${okText}</span>`
    : html`<span class=${cx("status status-warning", cls)}><${Icon} name="circle-x" size=${14} />${badText}</span>`;
}

export function MetricValue({ k, v, units }) {
  return isNum(v) ? html`<span class="num">${fmtMetric(k, v, units)}</span>` : html`<span class="dash">${DASH}</span>`;
}

export function Meter({ label, value, hint }) {
  return html`<div class="xr-meter">
    <${Progress} value=${isNum(value) ? value : null} label=${label} showValue=${isNum(value)} />
    ${hint ? html`<div class="xr-meter-hint">${hint}</div>` : null}
  </div>`;
}

export const nameOf = (names, id) => pointName(names && names[id], id);
export const countText = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many || `${one}s`}`;
export const STATUS_ICON = { done: icon("circle-check"), failed: icon("circle-x"), cancelled: icon("circle-slash"), running: icon("loader"), queued: icon("clock") };
