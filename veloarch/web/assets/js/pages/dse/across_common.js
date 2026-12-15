/**
 * Shared parts of Library › Across use cases (pages/dse/across*.js). Everything shown here is read at runtime from
 * the exploration engine's API; nothing of the engine is copied into this file.
 *
 * Exports
 *   Words
 *     humanize(s)                "core_load" → "Core load"
 *     patternLabel(p), classLabel(c), roleLabel(r), constraintLabel(c), unitLabel(u)
 *     fmtScore(v)                a fit score with two decimals ("0.95")
 *     fmtMargin(m)               a relative margin as a signed percentage ("+58%", "−680%")
 *     fmtValue(v, unit)          a constraint value with its unit (ASIL levels as letters)
 *   Status
 *     STATUS, statusOf(s)        {icon, label, long, rank} per fit status ("fits" | "partial" | "does not fit")
 *     StatusMark{status, short}  icon + text (monochrome: the icon carries the meaning, never a colour)
 *     StatusLegend{}             the three marks with their meaning
 *   Use cases
 *     ucParts(u)                 {id, title}: the use case's name without its leading id
 *     UcName{uc, ucs, inline}    two-line (id, then title) or inline name; uc is an id or {id, name}
 *     UcIds{ids, ucs}            compact list of use-case ids, each with its full name in a tooltip
 *   Long requests
 *     useShared(key, loader, {enabled, group})  → {data, error, loading, startedAt, reload}: a request shared by
 *                                every component (and every visit of the page) that asks for the same key, so a
 *                                minutes-long computation runs once and its answer is picked up when the user comes
 *                                back; with `group`, the previous answer of the group stays visible while a new key
 *                                of the same group loads
 *     invalidateShared(prefix)   drops finished entries whose key starts with prefix
 *     useNow(active)             Date.now(), refreshed every second while active
 *     SlowState{title, stage, startedAt, note, actions}  progress for a long synchronous computation
 *     useProfile()               "full" | "quick": the exploration profile of the server
 *     durationText(kind, profile)  how long a long computation takes ("about 4–5 minutes"), kind: "matrix" |
 *                                "start" | "minimal" | "family"
 *   Text
 *     markdownToHtml(md)         a small, escaping Markdown renderer for SafeHtml (headings, paragraphs, lists,
 *                                tables, code, emphasis); internal codes are removed with plain()
 *     fetchNames(ids, scenario)  {point id: [name, variant]} from the engine, 50 ids per request
 *   Diagram
 *     DesignDiagram{diagram, name}  server diagram (grey image; the narrow drawing on phones), its IP table, host core
 */
import { html, useEffect, useRef, useState } from "../../lib/preact.js";
import { air, withScenario } from "../../lib/api.js";
import { DASH, fmtElapsed, fmtNum, fmtSI, isNum } from "../../lib/format.js";
import { useApp } from "../../lib/store.js";
import { useSession } from "../../lib/session.js";
import { AirDiagram, Plain, dseHref, plain } from "../../lib/airchitec.js";
import { Details, Icon, Progress, Table, cx, useMediaQuery } from "../../lib/components.js";

// ------------------------------------------------------------------------------------------------ words
export function humanize(s) {
  const t = String(s ?? "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

const PATTERNS = { tightly_coupled: "Tightly coupled", decoupled: "Decoupled", in_core: "In the core" };
export const patternLabel = (p) => PATTERNS[p] || humanize(p);
const ACRONYMS = new Set(["ai", "aes", "cgra", "cpu", "dla", "dma", "ecc", "gpu", "hsm", "io", "iommu", "isa", "npu", "pe", "pqc", "simd", "soc", "trng", "vlen", "vpu"]);
export const classLabel = (c) =>
  c ? humanize(c).split(" ").map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w)).join(" ") : "Other";
export const roleLabel = (r) => humanize(r);

const CONSTRAINTS = {
  latency: "Latency",
  throughput: "Throughput",
  power: "Power",
  area: "Area",
  interconnect: "Interconnect load",
  core_load: "Host core load",
  interference: "Interference",
  safety_asil: "Safety level",
  functions: "Required functions",
  idle_hardware: "Idle hardware",
};
export const constraintLabel = (c) => CONSTRAINTS[c] || humanize(c);

export function unitLabel(u) {
  if (!u || u === "1") return "";
  return String(u).replace(/\bmm2\b/g, "mm²");
}

export const fmtScore = (v) => (isNum(v) ? v.toFixed(2) : DASH);

/** plain() of an engine sentence, starting with a capital letter. */
export function sentence(text) {
  const t = plain(text) || "";
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

export function fmtMargin(m) {
  if (!isNum(m)) return DASH;
  const p = m * 100;
  const text = Math.abs(p) >= 1000 ? fmtNum(Math.abs(p), 3) : Math.abs(p) >= 100 ? Math.abs(p).toFixed(0) : Math.abs(p).toFixed(1);
  if (Number(text) === 0) return "0%";
  return `${p < 0 ? "−" : "+"}${text}%`;
}

const ASIL = ["QM", "A", "B", "C", "D"];
export function fmtValue(v, unit) {
  if (unit === "ASIL" && Number.isInteger(v) && v >= 0 && v < ASIL.length) return v === 0 ? "QM" : `ASIL ${ASIL[v]}`;
  if (!isNum(v)) return DASH;
  if (unit === "mW" && Math.abs(v) >= 1000) return fmtSI(v / 1000, "W");
  const u = unitLabel(unit);
  return u ? `${fmtNum(v)} ${u}` : fmtNum(v);
}

// ------------------------------------------------------------------------------------------------ status
export const STATUS = {
  fits: { icon: "circle-check", label: "Fits", long: "Fits every requirement", rank: 0 },
  partial: { icon: "circle-dashed", label: "Partial", long: "Passes the hard filters but misses a requirement", rank: 1 },
  "does not fit": { icon: "circle-x", label: "Does not fit", long: "Fails at least one hard filter", rank: 2 },
};
const UNKNOWN = { icon: "circle-help", label: "Unknown", long: "No status was given", rank: 3 };
export const statusOf = (s) => STATUS[s] || UNKNOWN;
const statusClass = (s) => (s === "fits" ? "is-fits" : s === "partial" ? "is-partial" : "is-nofit");

export function StatusMark({ status, short, class: cls }) {
  const st = statusOf(status);
  return html`<span class=${cx("status across-status", statusClass(status), cls)} data-tip=${short ? st.long : undefined}>
    <${Icon} name=${st.icon} size=${14} /><span>${st.label}</span>
  </span>`;
}

export function StatusLegend({ class: cls }) {
  return html`<ul class=${cx("across-legend", cls)} aria-label="What the marks mean">
    ${Object.entries(STATUS).map(
      ([key, st]) => html`<li key=${key} class=${statusClass(key)} data-tip=${st.long}>
        <${Icon} name=${st.icon} size=${14} /><span>${st.label}</span>
      </li>`,
    )}
  </ul>`;
}

// ------------------------------------------------------------------------------------------------ use cases
export function ucParts(u) {
  const id = typeof u === "string" ? u : (u && u.id) || "";
  const name = (u && typeof u === "object" && u.name) || "";
  let title = name;
  if (name && id && name.startsWith(id)) title = name.slice(id.length).replace(/^[\s:·–—-]+/, "");
  if (title === id) title = "";
  return { id, title };
}

const findUc = (uc, ucs) => (typeof uc === "object" && uc ? uc : (ucs || []).find((u) => u.id === uc) || uc);

export function UcName({ uc, ucs, inline, class: cls }) {
  const { id, title } = ucParts(findUc(uc, ucs));
  if (inline) {
    return html`<span class=${cx("across-uc is-inline", cls)}><span class="across-uc-id">${id}</span>${title
      ? html`<span class="across-uc-title"> · ${title}</span>`
      : null}</span>`;
  }
  return html`<span class=${cx("across-uc", cls)}>
    <span class="across-uc-id">${id}</span>${title ? html`<span class="across-uc-title">${title}</span>` : null}
  </span>`;
}

export function UcIds({ ids, ucs, empty = "None" }) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) return html`<span class="muted">${empty}</span>`;
  return html`<span class="across-ucids">
    ${list.map((id) => {
      const { title } = ucParts(findUc(id, ucs));
      return html`<span key=${id} class="across-ucid" data-tip=${title || undefined}>${id}</span>`;
    })}
  </span>`;
}

// ------------------------------------------------------------------------------------------------ shared requests
const shared = new Map();

function startShared(key, loader, group) {
  for (const [k, e] of shared) {
    if (k !== key && group && e.group === group && e.done) shared.delete(k);
  }
  const entry = { key, group, startedAt: Date.now(), data: undefined, error: null, done: false };
  entry.promise = Promise.resolve()
    .then(loader)
    .then(
      (data) => {
        entry.data = data;
        entry.done = true;
        return data;
      },
      (error) => {
        entry.error = error;
        entry.done = true;
        throw error;
      },
    );
  entry.promise.catch(() => {});
  shared.set(key, entry);
  return entry;
}

export function invalidateShared(prefix) {
  for (const [k, e] of shared) if (k.startsWith(prefix) && e.done) shared.delete(k);
}

const view = (entry, previous) => ({
  data: entry ? (entry.done ? entry.data : previous) : previous,
  error: entry && entry.done ? entry.error : null,
  loading: !entry || !entry.done,
  startedAt: entry ? entry.startedAt : null,
});

export function useShared(key, loader, { enabled = true, group = null } = {}) {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const last = useRef({ group: null, data: undefined });
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState(() => {
    const e = enabled && key ? shared.get(key) : null;
    return e ? view(e, undefined) : { data: undefined, error: null, loading: enabled && !!key, startedAt: null };
  });

  useEffect(() => {
    if (!enabled || !key) {
      setState({ data: undefined, error: null, loading: false, startedAt: null });
      return undefined;
    }
    let alive = true;
    let entry = shared.get(key);
    if (!entry || (entry.done && entry.error)) entry = startShared(key, () => loaderRef.current(), group);
    const previous = group && last.current.group === group ? last.current.data : undefined;
    setState(view(entry, previous));
    const settle = () => {
      if (!alive) return;
      if (entry.done && !entry.error) last.current = { group, data: entry.data };
      setState(view(entry, previous));
    };
    entry.promise.then(settle, settle);
    return () => {
      alive = false;
    };
  }, [key, enabled, nonce]);

  const reload = () => {
    const e = shared.get(key);
    if (e && !e.done) return;
    shared.delete(key);
    setNonce((n) => n + 1);
  };
  return { ...state, reload };
}

export function useNow(active, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [active, ms]);
  return now;
}

export function useProfile() {
  const { info } = useApp();
  return info && info.airchitec && info.airchitec.profile === "test" ? "quick" : "full";
}

const DURATIONS = {
  matrix: { full: "about 4–5 minutes", quick: "a few seconds" },
  start: { full: "up to about 2 minutes", quick: "a few seconds" },
  minimal: { full: "half a minute to 2 minutes for each use case that does not fit", quick: "a few seconds" },
  family: { full: "several minutes", quick: "under a minute" },
};
export const durationText = (kind, profile) => (DURATIONS[kind] || DURATIONS.start)[profile === "quick" ? "quick" : "full"];

export function SlowState({ title, stage, startedAt, note, actions, class: cls }) {
  const now = useNow(true);
  const elapsed = startedAt ? Math.max(0, (now - startedAt) / 1000) : null;
  return html`<div class=${cx("job-progress across-slow", cls)} role="status" aria-live="polite">
    <div class="job-head">
      <span class="spinner" aria-hidden="true"></span>
      <div class="job-titles">
        <div class="job-title">${title}</div>
        ${stage ? html`<div class="job-stage">${stage}</div>` : null}
      </div>
      ${elapsed !== null ? html`<span class="job-elapsed" data-tip="Elapsed time">${fmtElapsed(elapsed)}</span>` : null}
    </div>
    <${Progress} indeterminate showValue=${false} />
    ${note ? html`<p class="across-slow-note">${note}</p>` : null}
    ${actions ? html`<div class="row row-wrap gap-8">${actions}</div>` : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ markdown
const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Inline Markdown of one (already plain) text: code spans, bold, emphasis with "*", links. */
function inline(text) {
  const parts = String(text).split("`");
  return parts
    .map((part, i) => {
      if (i % 2 === 1 && i < parts.length - 1) return `<code>${escapeHtml(part)}</code>`;
      let t = escapeHtml(i % 2 === 1 ? "`" + part : part);
      t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      t = t.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
      t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => `<a href="${url}">${label}</a>`);
      return t;
    })
    .join("");
}

const cleanText = (s) => inline(plain(s) || "");
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const splitRow = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

export function markdownToHtml(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) out.push(`<p>${cleanText(para.join(" "))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((it) => `<li>${cleanText(it)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flushPara();
      flushList();
      const code = [];
      for (i += 1; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      flushList();
      const level = Math.min(6, heading[1].length + 1);
      out.push(`<h${level}>${cleanText(heading[2])}</h${level}>`);
      continue;
    }
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      flushPara();
      flushList();
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-+:$/.test(c) ? "right" : ""));
      const body = [];
      for (i += 2; i < lines.length && TABLE_ROW.test(lines[i]); i++) body.push(splitRow(lines[i]));
      i -= 1;
      const cell = (tag, c, k) => `<${tag}${align[k] ? ` align="${align[k]}"` : ""}>${cleanText(c)}</${tag}>`;
      out.push(
        `<table><thead><tr>${head.map((c, k) => cell("th", c, k)).join("")}</tr></thead><tbody>${body
          .map((r) => `<tr>${r.map((c, k) => cell("td", c, k)).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      continue;
    }
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushPara();
      const tag = item[2] ? "ol" : "ul";
      if (!list || list.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push(item[3]);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      flushPara();
      flushList();
      out.push("<hr>");
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushPara();
  flushList();
  return out.join("\n");
}

// ------------------------------------------------------------------------------------------------ architectures
const archCache = new Map();

/** An architecture document of the fit API (source "uc" | "example" | "scenario"), cached per scope and revision. */
export function getArchitecture(scenario, rev, source, id) {
  const key = `${scenario}|${rev}|${source}:${id}`;
  if (!archCache.has(key)) {
    const p = air.get(withScenario(`/api/fit/architecture?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`, scenario));
    archCache.set(key, p);
    p.catch(() => archCache.delete(key));
    if (archCache.size > 60) archCache.delete(archCache.keys().next().value);
  }
  return archCache.get(key);
}

/** "uc:UC_05" → {source: "uc", id: "UC_05"}; null for anything else. */
export function parseStart(value) {
  const v = String(value || "");
  const i = v.indexOf(":");
  const source = i < 0 ? v : v.slice(0, i);
  if (!["uc", "example", "scenario", "empty"].includes(source)) return null;
  return { source, id: i < 0 ? "" : v.slice(i + 1) };
}

// ------------------------------------------------------------------------------------------------ names
export async function fetchNames(ids, scenario) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  const chunks = [];
  for (let i = 0; i < unique.length; i += 50) chunks.push(unique.slice(i, i + 50));
  const results = await Promise.all(
    chunks.map((chunk) => air.get(withScenario(`/api/names?ids=${chunk.map(encodeURIComponent).join(",")}`, scenario)).catch(() => ({}))),
  );
  return Object.assign({}, ...results);
}

// ------------------------------------------------------------------------------------------------ diagram
const cardHref = (id) => dseHref.card(id);

export function DesignDiagram({ diagram, name }) {
  const narrow = useMediaQuery("(max-width: 719px)");
  const partnerWords = useSession().partner_ips_in_explorations !== false;
  if (!diagram || !diagram.svg) return null;
  const ips = diagram.partner_ips || [];
  const ipTitle = partnerWords ? "Project IPs in this design" : "Your IP in this design";
  const host = diagram.host_candidates || null;
  const columns = [
    {
      key: "name",
      label: "IP",
      render: (r) => html`<a href=${cardHref(r.card)} data-tip=${`${r.card} · ${r.instance_id}`}>${r.name || r.card}</a>`,
    },
    { key: "partner", label: "Provided by", render: (r) => r.partner || null },
    { key: "role", label: "Role in this design", render: (r) => html`<${Plain} t=${r.role} />` },
    {
      key: "attach",
      label: "Connects to",
      render: (r) => html`${r.attach || DASH}${r.pattern ? html`<span class="muted"> · ${patternLabel(r.pattern).toLowerCase()}</span>` : null}`,
    },
    {
      key: "interfaces",
      label: "Interfaces",
      render: (r) => ((r.interfaces || []).length ? r.interfaces.map((x) => String(x).toUpperCase()).join(", ") : null),
    },
  ];
  return html`<div class="stack gap-16">
    <${AirDiagram} svg=${narrow && diagram.svg_narrow ? diagram.svg_narrow : diagram.svg} title=${name || "Block diagram"} filename=${`${(name || "diagram").replace(/[^A-Za-z0-9_.-]+/g, "_")}.svg`} />
    ${partnerWords || ips.length
      ? html`<${Details} summary=${ipTitle} meta=${ips.length ? String(ips.length) : "None"}>
          <div class="stack gap-8">
            <${Table} dense columns=${columns} rows=${ips} rowKey="instance_id" empty="No project IP." ariaLabel=${ipTitle} />
            ${host && host.host ? html`<p class="small muted">Host core: <a href=${cardHref(host.host)}>${host.host}</a></p>` : null}
          </div>
        </${Details}>`
      : null}
  </div>`;
}
