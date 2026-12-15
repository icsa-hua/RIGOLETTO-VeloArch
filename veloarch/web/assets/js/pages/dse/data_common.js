/**
 * Shared parts of the exploration-engine data library pages (Workloads, IP cards, Design space, Calibration).
 * Everything shown here is read at runtime from the exploration engine's API; nothing of it is copied.
 *
 * Exports
 *   LIB                         addresses of the library pages (#/library/…)
 *   WHY                         the reasons given when a write needs a study ("open or create a study")
 *   useScope()                  → {scenario, isBase, study, studyName, label, needScenario, bump, rev, available}
 *                               the data scope of the page: a study's own data or the read-only base data
 *                               (names from lib/airchitec.js useScopeName)
 *   ScopeNote                   "Base data · read-only" for a PageHeader's meta line (nothing for a study's data)
 *   useShownColumns(key, defaults) → [shown keys, setShown]: a table's visible optional columns, kept in localStorage
 *   useWrite()                  → write(subpath, body, {method, reason, query}): POST/DELETE in the scope's study data
 *                               (asks to open or create a study in the base data; resolves null when cancelled)
 *   useUseCases()               → {list, byId, name(id), loading, error, reload} from GET /api/ucs
 *   useVeloModels()             → {byWorkload(id) → VeloArch model summary | null}
 *   useCardVocab()              → [vocab | null, error, retry()]: GET /api/vocab/cards (kept for the session)
 *   FAMILY_LABEL, cardTypeLabel(t), classLabel(c)   words for IP-card families, types and classes
 *   veloArchOrigin(w)           true when a workload came from VeloArch (id "wl_va_…" or VeloArch named in its
 *                               provenance or description)
 *   FromVeloBadge{title}        the "From VeloArch" badge
 *   engineText(s)               plain(s) with the engine's own name written as "the exploration engine"
 *   unitText(u)                 "1/s" → "/s", "mm2" → "mm²", "us" → "µs", "1" → ""
 *   QVal{q, digits, badge}      a sourced value: number, unit and its provenance badge
 *   fmtMacs, fmtOps, fmtAI, fmtMacRate, fmtCount     number formats of the characterisation
 *   fmtExact(v)                 integers exactly (16,384), other numbers with 4 significant digits
 *   Markdown{text}              Markdown from the engine (request sheets, fit reports) as sanitised HTML
 *   RemoveDialog                lib/airchitec.js RemoveDocDialog (re-exported)
 *   storageSession              sessionStorage that never throws
 */
import { html, useCallback, useEffect, useMemo, useState } from "../../lib/preact.js";
import { air, errorMessage, useApi, withScenario } from "../../lib/api.js";
import { DASH, fmtNum, fmtSI, isNum } from "../../lib/format.js";
import { BASE_SCENARIO, useScenario } from "../../lib/store.js";
import { sessionNow } from "../../lib/session.js";
import { ProvBadge, RemoveDocDialog, plain, useAirData, useScenarioWrite, useScopeName } from "../../lib/airchitec.js";
import { Badge, Icon, SafeHtml, cx, icon } from "../../lib/components.js";

const enc = encodeURIComponent;

// ------------------------------------------------------------------------------------------------ addresses
export const LIB = {
  workloads: () => "#/library/workloads",
  workload: (id) => `#/library/workloads/${enc(id)}`,
  newWorkload: (from) => (from ? `#/library/workloads/new?mode=copy&from=${enc(from)}` : "#/library/workloads/new"),
  editWorkload: (id) => `#/library/workloads/${enc(id)}/edit`,
  cards: () => "#/library/cards",
  card: (id) => `#/library/cards/${enc(id)}`,
  newCard: (from) => (from ? `#/library/cards/new?mode=copy&from=${enc(from)}` : "#/library/cards/new"),
  editCard: (id) => `#/library/cards/${enc(id)}/edit`,
  space: () => "#/library/space",
  calibration: () => "#/library/calibration",
  usecase: (uc) => `#/library/usecases/${enc(uc)}`,
  usecases: () => "#/library/usecases",
  model: (id) => `#/library/models/${enc(id)}`,
  models: () => "#/library/models",
  explorations: (uc) => (uc ? `#/library/explorations/${enc(uc)}` : "#/library/explorations"),
  settings: () => "#/settings",
};

export const WHY = {
  workload: "Workloads are added and changed in a study's own data; the base data stays as it is. Open or create a study to continue.",
  assign: "Assignments to use cases are kept in a study's own data. Open or create a study to continue.",
  card: "IP cards are added and changed in a study's own data; the base data stays as it is. Open or create a study to continue.",
  edit: "Values are changed in a study's own data; the base data stays as it is. Open or create a study to continue.",
  remove: "Removing and hiding happen in a study's own data; the base data stays as it is. Open or create a study to continue.",
  calibration: "A calibration is applied to a study's own data; the base data stays as it is. Open or create a study to continue.",
  import: "Imported workloads are kept in a study's own data. Open or create a study to continue.",
};

// ------------------------------------------------------------------------------------------------ storage
export const storageSession = {
  get(key) {
    try {
      const v = window.sessionStorage.getItem(key);
      return v === null ? null : JSON.parse(v);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // storage unavailable or full: the draft lasts for this page only
    }
  },
  remove(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

// ------------------------------------------------------------------------------------------------ scope
/** The data scope of a library page: the current study's own data, or the read-only base data. */
export function useScope() {
  const sc = useScenario();
  const scenario = sc ? sc.scenario : BASE_SCENARIO;
  const isBase = !sc || sc.isBase;
  const named = useScopeName(scenario);
  const study = isBase ? null : named.study;
  return { ...(sc || {}), scenario, isBase, study, studyName: study ? study.name : null, label: named.name };
}

/** The scope of the page, for the meta line of a PageHeader: shown only for the read-only base data (the top bar
 *  already names the study whose data the page shows). */
export function ScopeNote({ scope }) {
  if (!scope || !scope.isBase) return null;
  return html`<span class="dd-scope" data-tip="The base data of the exploration engine is read-only: changes go into a study's own data.">
    <${Icon} name="lock" size=${13} /><span>Base data · read-only</span>
  </span>`;
}

/** The optional columns of a table shown by default, remembered per table in localStorage (spec §10.7). */
export function useShownColumns(key, defaults) {
  const storageKey = `veloarch.columns.${key}`;
  const [shown, setShown] = useState(() => {
    try {
      const v = JSON.parse(window.localStorage.getItem(storageKey) || "null");
      return Array.isArray(v) ? v : defaults;
    } catch {
      return defaults;
    }
  });
  const set = useCallback(
    (next) => {
      setShown(next);
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // storage unavailable: the choice lasts for this page view
      }
    },
    [storageKey],
  );
  return [shown, set];
}

/** A write into the scope's study data (asks to open or create a study when the page shows the base data). */
export function useWrite() {
  const write = useScenarioWrite();
  return useCallback((subpath, body, opts = {}) => write(subpath, body, { ...opts, reason: opts.reason || WHY.edit }), [write]);
}

// ------------------------------------------------------------------------------------------------ use cases, models
export function useUseCases() {
  const { data, error, loading, reload } = useAirData("/api/ucs");
  const list = Array.isArray(data) ? data : [];
  const byId = useMemo(() => Object.fromEntries(list.map((u) => [u.id, u])), [data]);
  const name = useCallback((id) => (byId[id] && byId[id].name) || id, [byId]);
  return { list, byId, name, loading, error, reload };
}

/** VeloArch's analysed models, to link a workload that came from VeloArch back to its model. */
export function useVeloModels() {
  const { data } = useApi("/api/models");
  return useMemo(() => {
    const models = Array.isArray(data) ? data : [];
    const byWorkload = (id) =>
      models.find(
        (m) =>
          (Array.isArray(m.handoffs) && m.handoffs.includes(id)) ||
          (m.handoff && m.handoff.default_workload_id === id),
      ) || null;
    return { models, byWorkload };
  }, [data]);
}

// ------------------------------------------------------------------------------------------------ IP-card words
export const FAMILY_LABEL = { ai_numeric: "AI and numeric", non_ai: "Function unit" };
// without partner IP in the explorations, the only partner-type cards are the visitor's own
export const cardTypeLabel = (t) =>
  t === "partner" ? (sessionNow().partner_ips_in_explorations === false ? "Your IP" : "Partner IP") : t === "generic" ? "Generic template" : t || "";
const ACRONYMS = new Set(["ai", "isa", "ip", "hsm", "dla", "iommu", "trng", "cgra", "simd", "npu", "vpu", "cpu", "fpu", "dma", "ecc", "asil", "pqc", "dram"]);
/** "fixed_function_dla" → "Fixed function DLA" */
export function classLabel(c) {
  const words = String(c || "").split("_").filter(Boolean).map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w));
  const text = words.join(" ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

let cardVocab = null;
export function useCardVocab() {
  const [state, setState] = useState({ vocab: cardVocab, error: null, attempt: 0 });
  useEffect(() => {
    if (cardVocab) return undefined;
    let alive = true;
    air.get("/api/vocab/cards").then(
      (v) => {
        cardVocab = v;
        if (alive) setState((s) => ({ ...s, vocab: v, error: null }));
      },
      (err) => alive && setState((s) => ({ ...s, error: err })),
    );
    return () => {
      alive = false;
    };
  }, [state.attempt]);
  return [state.vocab, state.error, () => setState((s) => ({ ...s, error: null, attempt: s.attempt + 1 }))];
}

const VELO_RX = /\bVeloArch\b/;

export function veloArchOrigin(w) {
  if (!w) return false;
  if (typeof w.id === "string" && w.id.startsWith("wl_va_")) return true;
  const prov = w.provenance && typeof w.provenance === "object" ? w.provenance.ref : null;
  return VELO_RX.test(String(prov || "")) || VELO_RX.test(String(w.description || ""));
}

export function FromVeloBadge({ title }) {
  return html`<${Badge} variant="outline" size="sm" icon="boxes" title=${title || "Made from a PyTorch model analysed in VeloArch"}>From VeloArch</${Badge}>`;
}

// ------------------------------------------------------------------------------------------------ text and numbers
export function engineText(s) {
  if (typeof s !== "string" || !s) return s;
  const t = s
    // the engine's own stamps on values changed in a study's data set
    .replace(/(^|[—;]\s*)scenario [A-Za-z0-9_-]+: (set|edited|note edited) (\d{4}-\d{2}-\d{2})/g, (m, pre, what, date) => `${pre}${what === "set" ? "Set" : what === "edited" ? "Changed" : "Note changed"} in study data on ${date}`)
    .replace(/(^|[—;]\s*)scenario [A-Za-z0-9_-]+: copied from (\S+) (\d{4}-\d{2}-\d{2})/g, "$1Copied from $2 into study data on $3")
    .replace(/(^|[—;]\s*)scenario [A-Za-z0-9_-]+: workload assigned in the UI/g, "$1Assigned in study data")
    .replace(/\(entered in scenario [A-Za-z0-9_-]+ (\d{4}-\d{2}-\d{2})/g, "(entered in study data on $1")
    .replace(/\bassigned in scenario [A-Za-z0-9_-]+/g, "assigned in study data")
    .replace(/\bscenario '?(base)'?/g, "the base data")
    .replace(/\bin a named scenario\b/g, "in a study's data")
    .replace(/\bscenario '?[A-Za-z0-9_-]+'?/g, "study data")
    .replace(/\(config\/[\w.-]+\.yaml(?=[,;)])/g, "(the engine's configuration")
    .replace(/\bconfig\/[\w.-]+\.yaml\b/g, "the engine's configuration")
    .replace(/`airchitec calibrate`/g, "calibration");
  return plain(t)
    .replace(/(^|[.!?]\s+)AIrchitec's\b/g, "$1The exploration engine's")
    .replace(/(^|[.!?]\s+)AIrchitec\b/g, "$1The exploration engine")
    .replace(/\bAIrchitec's\b/g, "the exploration engine's")
    .replace(/\bAIrchitec\b/g, "the exploration engine");
}

export function unitText(u) {
  if (!u || u === "1") return "";
  const map = { "1/s": "/s", mm2: "mm²", us: "µs", "MAC/cycle": "MAC/cycle" };
  return map[u] || u;
}

export const fmtExact = (v, digits = 4) => (!isNum(v) ? DASH : Number.isInteger(v) && Math.abs(v) < 1e15 ? Math.round(v).toLocaleString("en-US") : fmtNum(v, digits));

function valueText(v, digits) {
  if (v === null || v === undefined || v === "") return DASH;
  if (typeof v === "number") return fmtExact(v, digits);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.length ? v.map((x) => valueText(x, digits)).join(", ") : "none";
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k} ${valueText(x, digits)}`).join(", ");
  return String(v);
}

export function QVal({ q, digits = 4, badge = true, class: cls }) {
  if (!q || (q.value === undefined && q.values === undefined)) return html`<span class="dash">${DASH}</span>`;
  const v = q.value !== undefined ? q.value : q.values;
  const u = unitText(q.unit);
  const text = valueText(v, digits);
  const sep = u && u.startsWith("/") ? "" : " ";
  return html`<span class=${cx("dd-q", cls)}><span class="num">${text}${u ? `${sep}${u}` : ""}</span>${badge && q.source
    ? html`<${ProvBadge} q=${q} />`
    : null}</span>`;
}

export const fmtCount = (v) => (isNum(v) ? (Math.abs(v) < 1000 ? fmtNum(v) : fmtSI(v, "")) : DASH);
export const fmtMacs = (v) => (isNum(v) ? (Math.abs(v) < 1000 ? `${fmtNum(v)} MAC` : fmtSI(v, "MAC")) : DASH);
export const fmtOps = (v) => (isNum(v) ? (Math.abs(v) < 1000 ? `${fmtNum(v)} OP` : fmtSI(v, "OP")) : DASH);
export const fmtAI = (v) => (isNum(v) ? `${fmtNum(v)} ops/B` : DASH);
export const fmtMacRate = (v) => (isNum(v) ? fmtSI(v, "MAC/s") : DASH);

/** A number and its unit as separate strings, for a Stat tile: siParts(94256128, "MAC") → ["94.3", "MMAC"]. */
export function siParts(v, unit) {
  if (!isNum(v)) return [DASH, ""];
  if (Math.abs(v) < 1000) return [fmtNum(v), unit];
  const text = fmtSI(v, unit);
  const i = text.lastIndexOf(" ");
  return i > 0 ? [text.slice(0, i), text.slice(i + 1)] : [text, ""];
}

// ------------------------------------------------------------------------------------------------ Markdown
const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function inline(text) {
  // code spans are kept as typed; the rest is cleaned of internal codes, escaped and formatted
  return String(text)
    .split("`")
    .map((part, i) => {
      if (i % 2) return `<code>${escapeHtml(part)}</code>`;
      let t = escapeHtml(engineText(part) || "");
      t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      t = t.replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1<em>$2</em>");
      t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
      return t;
    })
    .join("");
}

const isTableRow = (l) => /^\s*\|.*\|\s*$/.test(l);
const isRule = (l) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** A small Markdown reader for the engine's texts: headings, paragraphs, lists, tables, code, quotes, rules. */
export function markdownToHtml(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (/^```/.test(line.trim())) {
      const body = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) body.push(lines[i++]);
      i += 1;
      out.push(`<pre><code>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length + 1);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && isRule(lines[i + 1])) {
      const head = cells(line);
      const aligns = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : ""));
      i += 2;
      const rows = [];
      while (i < lines.length && isTableRow(lines[i])) rows.push(cells(lines[i++]));
      const cell = (tag, text, k) => `<${tag}${aligns[k] ? ` align="${aligns[k]}"` : ""}>${inline(text)}</${tag}>`;
      out.push(
        `<table><thead><tr>${head.map((h, k) => cell("th", h, k)).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c, k) => cell("td", c, k)).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "");
        i += 1;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) item += ` ${lines[i++].trim()}`;
        items.push(`<li>${inline(item)}</li>`);
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${inline(quote.join(" "))}</blockquote>`);
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^```/.test(lines[i].trim()) &&
      !(isTableRow(lines[i]) && i + 1 < lines.length && isRule(lines[i + 1])) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])
    ) {
      para.push(lines[i++].trim());
    }
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}

export function Markdown({ text, class: cls }) {
  const source = useMemo(() => markdownToHtml(text), [text]);
  return html`<${SafeHtml} html=${source} class=${cx("dd-md", cls)} />`;
}

// ------------------------------------------------------------------------------------------------ remove / hide
export const RemoveDialog = RemoveDocDialog;

// ------------------------------------------------------------------------------------------------ small bits
export const sourceWord = {
  assumption: "Assumption",
  estimate: "Estimate",
  document: "Document",
  partner: "Partner data",
  calibrated: "Calibrated",
  measured: "Measured",
};

export function errorText(err) {
  return engineText(errorMessage(err));
}

export { icon, withScenario };
