/**
 * Helpers for the AIrchitec part of the UI (architecture exploration). All AIrchitec content is read at runtime
 * through its HTTP API (mounted at /airchitec); nothing of AIrchitec is copied here.
 *
 * Exports
 *   Text
 *     plain(text)                text without internal register codes (decision/assumption/convention numbers, model
 *                                section numbers, docs/*.md paths) and with input-document tags in words
 *     plainInline(text)          the same, for use inside a sentence (no leading capital article)
 *     plainOr(text)              plain(text), or a word for the kind of record when the text is nothing but codes
 *     Plain{t, tag = "span", names, class}  renders plainOr(named(t, names)); the original text is in the tooltip
 *     pointName(n, id)           a design point's short name: "name · variant" (n = {name, variant} | [name, variant])
 *     PointName{n, id, inline}   name with the variant on a second line (or inline), the id in the tooltip
 *     named(text, names)         replaces whole-word point ids in text by their short names ({id: [name, variant]})
 *   Provenance
 *     SOURCES, SOURCE_LETTER, SOURCE_LABEL
 *     ProvBadge{source, reference, uncertainty, q}   letter badge A/E/D/P/C/M (q = a sourced value {source, ref, …})
 *     ProvLegend                 the six badges with their words
 *     TrustChip{trust}           "Trust medium · 42 parameters" with counts per source; weakest in the tooltip
 *     Quantity{q, digits}        a sourced value: number, unit and its badge
 *     OriginBadge{origin}        "New" (made in the scenario) / "Adjusted" (a base document changed in it)
 *     kindLabel(kind)            "uc_profile" → "Use case" …
 *   Addresses and data
 *     dseHref.{usecases(), usecase(uc, tab), newUsecase(), results(uc?, view, sel), across(tab), data(tab), card(id),
 *       workload(id), report()}  library addresses (#/library/…) and RESULT_VIEWS (view → path under
 *       #/library/explorations/<uc>/ and #/study/<id>/results/)
 *     shortHash(sha, n = 12), HashText{value, n}     an abbreviated SHA-256 with the full value in a tooltip + copy
 *     AirDiagram{svg, title, filename}   a server-made SVG shown as an <img> (never injected), grey (inverted in the
 *                                dark theme), with "Download SVG"
 *     useAirData(path, {deps, scenario = true, enabled})  useApi over air.get(path + ?scenario=<current>), reloaded
 *                                when the data scope or its revision changes → {data, error, loading, reload, setData}
 *     useScenarioWrite()        → write(subpath, body, {method = "POST", reason, query}): makes sure a study's data is
 *                                the scope (in the base data it asks the user to open or create a study, showing
 *                                `reason`), calls /api/scenarios/<name><subpath>, bumps the revision; resolves null
 *                                when the user cancels
 *   UI (user-facing words: "study data" / "base data" / "data set", "exploration engine" — never "scenario")
 *     NotInstalled{reason, title}           the panel shown instead of an exploration page when AIrchitec is missing
 *     AirInstallHelp{reason}                 install commands (+ the server's reason when it is not the usual one)
 *     ScopeSelect                            top-bar data scope menu on library pages: "Data: <study name>" | "Base
 *                                            data (read-only)" | other data sets; New study…, Review changes…
 *                                            (ScenarioSelect is kept as an alias)
 *     useScopeName(scenario)                 → {name ("Base data" | study name | data set name), study, base}
 *     ScenarioDialogs                        "Keep your change in a study" (needScenario), New study
 *                                            (openNewScenario) and Review changes dialogs (mounted once)
 *     RemoveDocDialog{open, kind, id, name, onClose, onDone(result)}   remove a document from the current data scope
 *                                after showing what the removal touches (moves it to the trash or hides it)
 */
import { html, useCallback, useEffect, useMemo, useState } from "./preact.js";
import { air, airUrl, download, errorMessage, setMessageCleaner, useApi, withScenario } from "./api.js";
import { DASH, fmtInt, fmtNum, isNum, plural } from "./format.js";
import { BASE_SCENARIO, useScenario } from "./store.js";
import { uniqueName, useStudy } from "./study.js";
import {
  Badge,
  Button,
  Callout,
  Code,
  CopyButton,
  Details,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  Menu,
  RadioGroup,
  Spacer,
  Table,
  Textarea,
  confirm,
  cx,
  icon,
  toast,
} from "./components.js";

// ------------------------------------------------------------------------------------------------ plain text
const MARK = "\u0001";
const REGISTER = String.raw`(?:ASSUMPTIONS|MODELS|DECISIONS|CONVENTIONS)`;
const NUMS = String.raw`\d+(?:\.\d+)*`;
const RANGE = String.raw`(?:\s*[–-]\s*M?${NUMS})?`;
// a single code; a register word directly in front belongs to it
const CODE = new RegExp(
  [
    String.raw`(?:${REGISTER}\s+)?docs\/[\w./-]+\.md(?:\s*§\s*${NUMS})?`,
    String.raw`(?:${REGISTER}\s+)?\b(?:CV|[DAC])-\d{2,3}[a-z]?\b(?![-\w])`,
    String.raw`MODELS\s+M${NUMS}${RANGE}\b`,
    String.raw`(?:${REGISTER}\s+)?\bM\d+\.\d+(?:\.\d+)*${RANGE}\b`,
    String.raw`${REGISTER}\s+§\s*${NUMS}`,
    String.raw`AIrchitec's own assumption`,
  ].join("|"),
  "g",
);
// short tokens that count as codes only next to a real one (so "Cortex-M4" or "§ 2" in prose stay)
const BARE = String.raw`(?:\bM\d{1,2}\b|§\s*${NUMS})`;
const SEP = String.raw`(?:\s*(?:,|;|\/|…|\band\b|\bto\b|\bextends\b|[–-])\s*|\s+)`;
const CLAUSE_END = String.raw`(?=\s*(?:[);:]|$|\.(?:\s|$)))`;
const RX = {
  bareAfter: new RegExp(`${MARK}${SEP}${BARE}`, "g"),
  bareBefore: new RegExp(`${BARE}${SEP}${MARK}`, "g"),
  extends: new RegExp(String.raw`${MARK}\s*\(extends\s+(?:${MARK}|${BARE})\)`, "g"),
  run: new RegExp(`${MARK}(?:${SEP}${MARK})+`, "g"),
  bracketOnly: new RegExp(String.raw`\s*\((?:\s*(?:see|cf\.)\s+)?${MARK}\s*\)`, "g"),
  withNote: new RegExp(String.raw`([;,])\s*${MARK}\s*\(([^()]*)\)`, "g"),
  clauseLead: new RegExp(String.raw`([;.])\s*${MARK}\s*:\s*`, "g"),
  bracketLead: new RegExp(String.raw`\(\s*${MARK}\s*[:;,]\s*`, "g"),
  trailing: new RegExp(String.raw`\s*[;,]\s*(?:see\s+|rationale in\s+)?${MARK}${CLAUSE_END}`, "g"),
  pointer: new RegExp(String.raw`\s*\b(?:as (?:in|per|described in|defined in|given in)|according to|following|see|per)\s+${MARK}${CLAUSE_END}`, "g"),
  governed: new RegExp(String.raw`\s*\b(?:in|as|of|closes|from|until|with|by|under)\s+${MARK}${CLAUSE_END}`, "g"),
  refTo: new RegExp(String.raw`\ba ref(?:erence)? to ${MARK}`, "g"),
  any: new RegExp(MARK, "g"),
  taggedFile: /\bI[1-6] (?=D\d\.\d\b|[\w.-]+\.(?:xlsx|docx|pdf)\b)/g,
  inputTag: /\bI[1-6]\b(?!-)/g,
};
const ARTICLE_BEFORE =
  /(?:^|[.!?;:,(]|\b(?:of|in|from|by|to|with|on|at|for|than|and|or|as|via|beside|under|reading|read|whether|until|because|after|before|since|that|when|where))\s*$/i;
const VERB_AFTER = /^\s+(?:is|was|has|gives|gave|states|lists|says|names|defines|declares|describes|marks|publishes|asks|does)\b/;

function inputWords(match, offset, whole) {
  const before = whole.slice(0, offset);
  const sentenceStart = offset === 0 || /[.!?]\s+$/.test(before);
  const needsArticle = sentenceStart || ARTICLE_BEFORE.test(before) || VERB_AFTER.test(whole.slice(offset + match.length));
  if (!needsArticle) return "source document";
  return sentenceStart ? "The source document" : "the source document";
}

function tidy(text) {
  let t = text
    .replace(/\bthe the\b/gi, (m) => m.slice(0, 3))
    .replace(/\b(a|an|its|each|every|no) the\b/gi, "$1");
  for (let i = 0; i < 3; i++) {
    t = t
      .replace(/\(\s*[;,:]?\s*\)/g, "")
      .replace(/\(\s*[;,:]\s*/g, "(")
      .replace(/\s*[;,]\s*\)/g, ")")
      .replace(/\s+([,;.:)])/g, "$1")
      .replace(/\(\s+/g, "(")
      .replace(/([,;])\s*([,;:])/g, "$2")
      .replace(/\s{2,}/g, " ")
      .replace(/[;,:]\s*$/, "")
      .replace(/^\s*[;,:]\s*/, "");
  }
  return t.trim();
}

/**
 * The engine's own wording in the product's words: its stamps on values changed in a data set ("scenario st-x: edited
 * 2026-12-10"), its configuration paths, its command-line commands and its "scenario" vocabulary.
 */
function engineWords(text) {
  return text
    .replace(/(^|[—;]\s*)scenario [A-Za-z0-9_-]+: (set|edited|note edited) (\d{4}-\d{2}-\d{2})/g, (m, pre, what, date) =>
      `${pre}${what === "set" ? "Set" : what === "edited" ? "Changed" : "Note changed"} in study data on ${date}`)
    .replace(/(^|[—;]\s*)scenario [A-Za-z0-9_-]+: copied from (\S+) (\d{4}-\d{2}-\d{2})/g, "$1Copied from $2 into study data on $3")
    .replace(/(^|[—;]\s*)scenario [A-Za-z0-9_-]+: workload assigned in the UI/g, "$1Assigned in study data")
    .replace(/\(entered in scenario [A-Za-z0-9_-]+ (\d{4}-\d{2}-\d{2})/g, "(entered in study data on $1")
    .replace(/\bassigned in scenario [A-Za-z0-9_-]+/g, "assigned in study data")
    .replace(/\bin (?:a|the) (?:UI|named|user) scenario\b/g, "in a study's data")
    .replace(/\bscenario '?base'?(?![\w-])/g, "the base data")
    .replace(/\bscenario '?(?:st-[A-Za-z0-9_-]+|veloarch|[A-Za-z0-9]+[_-][A-Za-z0-9_-]*)'?/g, "study data")
    .replace(/\bscreening scenario\b/g, "screening case")
    .replace(/\bhanded over by VeloArch\b/g, "attached from VeloArch")
    .replace(/\bVeloArch hand-?over (package|folder)\b/gi, "VeloArch model $1")
    .replace(/\b(a|the) VeloArch hand-?over\b/gi, "$1 VeloArch model package")
    .replace(/\(config\/[\w.-]+\.yaml(?=[,;)])/g, "(the engine's configuration")
    .replace(/\bconfig\/[\w.-]+\.yaml\b/g, "the engine's configuration")
    .replace(/`?airchitec (?:calibrate)\b[^`]*`?/g, "calibration")
    .replace(/`airchitec [a-z-]+[^`]*`/g, "the exploration engine")
    .replace(/\bairchitec(?:\.[a-z_]+)+/g, "the exploration engine")
    .replace(/\bthe base scenario\b/g, "the base data")
    // what is left of the engine's word: its data sets
    .replace(/\bScenarios\b/g, "Data sets")
    .replace(/\bscenarios\b/g, "data sets")
    .replace(/\bScenario\b/g, "Data set")
    .replace(/\bscenario\b/g, "data set");
}

/** "AIrchitec" in the product's words (after plain(): its register codes contain the name too). */
function engineName(text) {
  return text
    .replace(/(^|[.!?:]\s+|\n)AIrchitec(?:'s)? assumption\b/g, "$1Exploration engine assumption")
    .replace(/\bAIrchitec(?:'s)? assumption\b/g, "exploration engine assumption")
    .replace(/(^|[.!?]\s+|\n)AIrchitec's\b/g, "$1The exploration engine's")
    .replace(/(^|[.!?]\s+|\n)AIrchitec\b/g, "$1The exploration engine")
    .replace(/\bAIrchitec's\b/g, "the exploration engine's")
    .replace(/\bAIrchitec\b/g, "the exploration engine");
}

export function plain(text) {
  if (typeof text !== "string" || !text) return text;
  return engineName(plainCodes(engineWords(text)));
}

function plainCodes(text) {
  let t = text.replace(/\banswers Q-[\w-]+/g, "answers an open question").replace(CODE, MARK);
  if (t.includes(MARK)) {
    for (let i = 0; i < 4; i++) t = t.replace(RX.bareAfter, MARK).replace(RX.bareBefore, MARK).replace(RX.extends, MARK);
    t = t
      .replace(RX.run, MARK)
      .replace(RX.bracketOnly, "")
      .replace(RX.withNote, "$1 $2")
      .replace(RX.clauseLead, "$1 ")
      .replace(RX.bracketLead, "(")
      .replace(RX.trailing, "")
      .replace(RX.pointer, "")
      .replace(RX.governed, "")
      .replace(RX.refTo, "a reference")
      .replace(RX.any, "");
  }
  t = t.replace(RX.taggedFile, "").replace(RX.inputTag, inputWords);
  return tidy(t);
}

export const plainInline = (text) => (plain(text) || "").replace(/^The /, "the ");

const RECORD_KINDS = [
  [/ASSUMPTIONS|\bA-\d/, "an assumption record"],
  [/DECISIONS|\bD-\d/, "a recorded decision"],
  [/MODELS|\bM\d/, "the model description"],
  [/CONVENTIONS|\bCV-\d/, "a recorded convention"],
];

export function plainOr(text) {
  const p = plain(text);
  if (typeof text === "string" && text.trim() && !p) {
    const kind = RECORD_KINDS.find(([rx]) => rx.test(text));
    return kind ? kind[1] : "a project record";
  }
  return p;
}

// AIrchitec error messages reach the screen through api.js: clean them the same way
setMessageCleaner("air", plain);

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function named(text, names) {
  if (typeof text !== "string" || !text || !names) return text;
  let t = text;
  const ids = Object.keys(names)
    .filter((id) => id && text.includes(id))
    .sort((a, b) => b.length - a.length);
  for (const id of ids) {
    t = t.replace(new RegExp(String.raw`(?<![\w.-])${escapeRx(id)}(?![\w-]|\.\w)`, "g"), () => pointName(names[id], id));
  }
  return t;
}

export function Plain({ t, tag = "span", names, class: cls }) {
  const shown = plainOr(named(t, names));
  const Tag = tag;
  return shown === t ? html`<${Tag} class=${cls}>${t}</${Tag}>` : html`<${Tag} class=${cls} data-tip=${t}>${shown}</${Tag}>`;
}

const nameParts = (n) => (!n ? [null, ""] : Array.isArray(n) ? [n[0], n[1] || ""] : [n.name, n.variant || ""]);

export function pointName(n, id) {
  const [name, variant] = nameParts(n);
  if (!name) return id || "";
  return variant ? `${name} · ${variant}` : name;
}

export function PointName({ n, id, inline, class: cls }) {
  const [name, variant] = nameParts(n);
  if (!name) return html`<span class=${cls}>${id}</span>`;
  return html`<span class=${cx("point-name", inline && "is-inline", cls)} data-tip=${id}>
    <span>${name}</span>${variant ? (inline ? html`<span class="point-variant"> · ${variant}</span>` : html`<span class="point-variant">${variant}</span>`) : null}
  </span>`;
}

// ------------------------------------------------------------------------------------------------ provenance
export const SOURCES = ["assumption", "estimate", "document", "partner", "calibrated", "measured"];
export const SOURCE_LETTER = { assumption: "A", estimate: "E", document: "D", partner: "P", calibrated: "C", measured: "M" };
export const SOURCE_LABEL = {
  assumption: "Assumption",
  estimate: "Estimate",
  document: "Document",
  partner: "Partner data",
  calibrated: "Calibrated",
  measured: "Measured",
};

export function ProvBadge({ source, reference, uncertainty, q, class: cls }) {
  const src = source || (q && q.source);
  if (!src) return null;
  const ref = reference ?? (q && q.ref);
  const unc = uncertainty ?? (q && q.uncertainty);
  const synthetic = typeof ref === "string" && ref.includes("SYNTHETIC");
  const label = SOURCE_LABEL[src] || src;
  const head = `${label}${isNum(unc) ? ` ±${Math.round(unc * 100)}%` : ""}${synthetic ? " · synthetic data" : ""}`;
  const tip = ref ? `${head}\n${plainOr(ref)}` : head;
  return html`<span class=${cx("prov", `prov-${src}`, cls)} tabindex="0" role="img" aria-label=${`Source: ${tip}`} data-tip=${tip}>${SOURCE_LETTER[src] || "?"}</span>`;
}

export function ProvLegend({ class: cls }) {
  return html`<span class=${cx("prov-legend", cls)} aria-label="Source legend">
    ${SOURCES.map((s) => html`<span key=${s}><span class=${`prov prov-${s}`} aria-hidden="true">${SOURCE_LETTER[s]}</span>${SOURCE_LABEL[s]}</span>`)}
  </span>`;
}

/** A document field path in words: "work_items[0].rate_per_channel" → "Work item 1 › rate per channel". */
export function fieldWords(path) {
  if (!/^[a-z][\w]*(?:\[\d+\])?(?:\.[\w]+(?:\[\d+\])?)*$/.test(path) || !/[._[]/.test(path)) return path;
  const words = path
    .split(".")
    .map((part) =>
      part
        .replace(/^(\w+?)s?\[(\d+)\]$/, (m, name, i) => `${name.replace(/_/g, " ")} ${Number(i) + 1}`)
        .replace(/_/g, " ")
        .replace(/\bmm2\b/g, "mm²"),
    )
    .join(" › ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function TrustChip({ trust, class: cls }) {
  if (!trust) return null;
  const counts = Object.entries(trust.counts || {})
    .filter(([, n]) => n)
    .map(([s, n]) => `${fmtInt(n)} ${SOURCE_LETTER[s] || s}`)
    .join(" · ");
  const weakest = (trust.weakest || []).slice(0, 8).map((w) => plainOr(fieldWords(String(w))));
  const tip = weakest.length ? `Weakest values:\n${weakest.join("\n")}` : undefined;
  return html`<span class=${cx("trust-chip", cls)} data-tip=${tip}>
    Trust <b>${trust.level || DASH}</b>
    ${isNum(trust.n_parameters) ? html`<span>· ${plural(trust.n_parameters, "parameter")}</span>` : null}
    ${counts ? html`<span class="muted">(${counts})</span>` : null}
  </span>`;
}

function formatValue(v, digits = 4) {
  if (v === null || v === undefined || v === "") return DASH;
  if (typeof v === "number") return fmtNum(v, digits);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

export function Quantity({ q, digits = 4, class: cls }) {
  if (!q || (q.value === undefined && q.values === undefined)) return html`<span class="dash">${DASH}</span>`;
  const value = q.value !== undefined ? formatValue(q.value, digits) : (q.values || []).map((v) => formatValue(v, digits)).join(", ");
  const unit = q.unit && q.unit !== "1" ? ` ${q.unit}` : "";
  return html`<span class=${cx("nowrap", cls)}><span class="num">${value}${unit}</span> <${ProvBadge} q=${q} /></span>`;
}

export function OriginBadge({ origin }) {
  if (origin === "user") return html`<${Badge} variant="solid" size="sm" title="Made in this study">New</${Badge}>`;
  if (origin === "adjusted") return html`<${Badge} variant="outline" size="sm" title="A base document changed in this study">Adjusted</${Badge}>`;
  return null;
}

const KIND_LABELS = {
  workload: "Workload",
  pe_card: "IP card",
  npu_template: "NPU template",
  platform: "Platform",
  uc_profile: "Use case",
  uc_spec: "Use-case specification",
  requirement_set: "Requirement set",
  calibration_data: "Calibration data",
  calibration_result: "Calibration result",
  architecture: "Architecture",
  dse_results: "Exploration results",
  fit_report: "Fit report",
  family_result: "Platform family",
  source_extract: "Source extract",
  characterisation: "Characterisation",
  influence_result: "Influence result",
};

export function kindLabel(kind) {
  return KIND_LABELS[kind] || String(kind || "").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

// ------------------------------------------------------------------------------------------------ addresses
export const RESULT_VIEWS = {
  recommendation: "recommendation",
  pareto: "alternatives/pareto",
  points: "alternatives/points",
  compare: "alternatives/compare",
  diagram: "details/diagram",
  sensitivity: "details/sensitivity",
  trust: "details/trust",
};

const enc = encodeURIComponent;

// Library addresses of the exploration-engine pages (the study steps have their own: lib/study.js stepHref)
export const dseHref = {
  usecases: () => "#/library/usecases",
  usecase: (uc, tab = "profile") => `#/library/usecases/${enc(uc)}/${tab}`,
  newUsecase: () => "#/library/usecases/new",
  results: (uc, view = "recommendation", sel = []) =>
    uc
      ? `#/library/explorations/${enc(uc)}/${RESULT_VIEWS[view] || view}${sel.length ? `?sel=${sel.map(enc).join(",")}` : ""}`
      : "#/library/explorations",
  across: (tab = "overview") => `#/library/across/${tab}`,
  data: (tab = "cards") => `#/library/${tab}`,
  card: (id) => `#/library/cards/${enc(id)}`,
  workload: (id) => `#/library/workloads/${enc(id)}`,
  report: () => "#/library/reports",
};

export function shortHash(sha, n = 12) {
  return sha ? String(sha).slice(0, n) : DASH;
}

export function HashText({ value, n = 12, class: cls }) {
  if (!value) return html`<span class="dash">${DASH}</span>`;
  return html`<span class=${cx("inline-code", cls)}>
    <code data-tip=${value}>${shortHash(value, n)}</code>
    <${CopyButton} text=${value} label="Copy the full hash" />
  </span>`;
}

export function AirDiagram({ svg, title = "Diagram", filename = "diagram.svg", class: cls }) {
  const src = useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg || "")}`, [svg]);
  if (!svg) return null;
  const save = () => {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    download(url, filename);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  return html`<figure class=${cx("air-figure", cls)}>
    <img class="air-diagram" src=${src} alt=${title} />
    <figcaption>
      <span>${title}</span>
      <${Button} size="sm" variant="ghost" icon="download" onClick=${save}>Download SVG</${Button}>
    </figcaption>
  </figure>`;
}

// ------------------------------------------------------------------------------------------------ data hooks
export function useAirData(path, { deps = [], scenario: scenarioOpt = true, enabled = true } = {}) {
  const { scenario, rev, available } = useScenario();
  const sc = scenarioOpt === true ? scenario : scenarioOpt || null;
  return useApi(() => air.get(withScenario(path, sc)), [path, sc, rev, ...deps], { enabled: enabled && available && !!path });
}

export function useScenarioWrite() {
  const { needScenario, bump } = useScenario();
  return useCallback(
    async (subpath, body, { method = "POST", reason, query } = {}) => {
      const name = await needScenario(reason);
      if (!name) return null;
      const result = await air(`/api/scenarios/${enc(name)}${subpath}`, { method, body, query });
      bump();
      return result;
    },
    [needScenario, bump],
  );
}

// ------------------------------------------------------------------------------------------------ not installed
const INSTALL_COMMANDS = "git submodule update --init\npip install -e external/airchitec";

/** Text with `backtick` spans shown as code. */
function CodeText({ text }) {
  return String(text)
    .split("`")
    .map((part, i) => (i % 2 ? html`<code key=${i}>${part}</code>` : part));
}

/**
 * How to install AIrchitec, plus the server's reason when it says more than "not installed" (an import error of a
 * broken installation, for example).
 */
export function AirInstallHelp({ reason }) {
  const extra = reason && !reason.includes("git submodule update --init");
  return html`<div class="stack gap-8">
    ${extra ? html`<${Callout} kind="warning" title="Why it is not available"><${CodeText} text=${reason} /></${Callout}>` : null}
    <span class="small muted">To install it, run in the VeloArch folder, then restart VeloArch:</span>
    <${Code}>${INSTALL_COMMANDS}</${Code}>
  </div>`;
}

export function NotInstalled({ reason, title = "Exploration engine not installed" }) {
  return html`<${EmptyState}
    icon="puzzle"
    title=${title}
    action=${html`<${Button} href="#/settings" icon="settings">Open settings</${Button}>`}
  >
    <div class="mt-16" style="width:100%;max-width:560px;text-align:left">
      <${Details} summary="How to install it">
        <p class="small muted mb-8">Use cases, explorations and recommendations come from the exploration engine (AIrchitec), an optional module. Model analysis and the hardware comparison work without it.</p>
        <${AirInstallHelp} reason=${reason} />
      </${Details}>
    </div>
  </${EmptyState}>`;
}

// ------------------------------------------------------------------------------------------------ data scope UI
// The exploration engine keeps edits in named data sets ("scenarios"). In this product each study owns one (named by
// the study id) and the base data is read-only. The UI speaks of "study data" and "base data", never of scenarios.
const scenarioPath = (name, sub = "") => `/api/scenarios/${enc(name)}${sub}`;

/**
 * Display name of a data scope: "Base data", the study's name, or the data set's own name.
 * → {name, study (summary | null), base (bool)}
 */
export function useScopeName(scenario) {
  const st = useStudy();
  const studies = (st && st.studies) || [];
  const current = st && st.study;
  if (!scenario || scenario === BASE_SCENARIO) return { name: "Base data", study: null, base: true };
  const study = (current && (current.scenario || current.id) === scenario ? current : null) || studies.find((s) => (s.scenario || s.id) === scenario) || null;
  return { name: study ? study.name : scenario, study, base: false };
}

export function ScopeSelect() {
  const sc = useScenario();
  const st = useStudy();
  const scope = useScopeName(sc && sc.scenario);
  if (!sc || !sc.available) return null;
  const { scenario, scenarios, setScenario, openChanges, isBase, statusError, bump } = sc;
  const studies = (st && st.studies) || [];
  const studyIds = new Set(studies.map((s) => s.scenario || s.id));
  const counts = new Map(scenarios.map((s) => [s.name, s.documents]));
  const others = scenarios.filter((s) => !studyIds.has(s.name));
  const current = scenarios.find((s) => s.name === scenario);
  const changes = current && isNum(current.documents) ? current.documents : null;
  const changedHint = (n) => (isNum(n) && n > 0 ? `${fmtInt(n)} changed` : null);
  const items = [
    ...(statusError
      ? [
          { label: "The data sets could not be loaded", description: statusError.message, icon: icon("triangle-alert"), disabled: true },
          { label: "Try again", icon: icon("refresh-cw"), onClick: () => bump() },
          { divider: true },
        ]
      : []),
    { group: "Show data of" },
    { label: "Base data", hint: "read-only", checked: isBase, onClick: () => setScenario(BASE_SCENARIO) },
    ...studies
      .filter((s) => s.scenario || counts.has(s.id))
      .map((s) => ({
        label: s.name,
        description: [s.model_name, s.use_case_name || s.use_case].filter(Boolean).join(" · ") || null,
        hint: changedHint(counts.get(s.scenario || s.id)),
        checked: (s.scenario || s.id) === scenario,
        onClick: () => setScenario(s.scenario || s.id),
      })),
    ...(others.length ? [{ group: "Other data sets" }] : []),
    ...others.map((s) => ({ label: s.name, hint: changedHint(s.documents), checked: s.name === scenario, onClick: () => setScenario(s.name) })),
    { divider: true },
    { label: "New study…", icon: "plus", onClick: () => st && st.openNewStudy() },
    { label: "Review changes…", icon: "git-compare", disabled: isBase, onClick: () => openChanges() },
  ];
  const what = isBase ? "Base data, read-only" : `Data of ${scope.study ? "the study " : ""}${scope.name}`;
  return html`<${Menu}
    items=${items}
    title="Data"
    align="end"
    menuClass="scope-menu"
    trigger=${(props) => html`<${Button}
      variant="secondary"
      size="sm"
      class="scope-btn"
      icon=${statusError ? icon("triangle-alert") : icon("database")}
      iconRight="chevron-down"
      title=${statusError ? `The data sets could not be loaded: ${statusError.message}` : `${what}${changes ? ` · ${plural(changes, "changed document")}` : ""}`}
      ariaLabel=${`Data: ${what}${changes ? `, ${plural(changes, "changed document")}` : ""}`}
      ...${props}
    ><span class="scope-label hide-mobile">Data:</span><span class="scope-name">${scope.name}</span>${isBase
      ? html`<span class="scope-meta hide-mobile">read-only</span>`
      : changes
        ? html`<span class="scope-count hide-mobile" aria-hidden="true">${fmtInt(changes)}</span>`
        : null}</${Button}>`}
  />`;
}

/** @deprecated the old name of ScopeSelect */
export const ScenarioSelect = ScopeSelect;

export function ScenarioDialogs() {
  const sc = useScenario();
  if (!sc || !sc.dialog) return null;
  const { dialog } = sc;
  if (dialog.type === "new") return html`<${ChooseStudyDialog} reason=${dialog.reason} createOnly=${true} />`;
  if (dialog.type === "need") return html`<${ChooseStudyDialog} reason=${dialog.reason} />`;
  if (dialog.type === "changes") return html`<${ChangesDialog} />`;
  return null;
}

/**
 * "Open or create a study": shown when an edit is made while the base data (read-only) is shown, or when a page asks
 * for a new study data set (openNewScenario). Resolves with the chosen data set name (the study's), or null.
 */
function ChooseStudyDialog({ reason, createOnly = false }) {
  const { scenarios, setScenario, bump, closeDialog } = useScenario();
  const st = useStudy();
  const studies = ((st && st.studies) || []).filter((s) => s.scenario || scenarios.some((x) => x.name === s.id));
  const studyIds = new Set(studies.map((s) => s.scenario || s.id));
  const others = scenarios.filter((s) => !studyIds.has(s.name));
  const firstChoice = createOnly ? "__new__" : (st && st.study && st.study.scenario) || (studies[0] && (studies[0].scenario || studies[0].id)) || (others[0] && others[0].name) || "__new__";
  const [choice, setChoice] = useState(firstChoice);
  const [name, setName] = useState(() => uniqueName("New study", (st && st.studies) || []));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const creating = choice === "__new__";
  const trimmed = name.trim();
  const problem = !creating ? null : !trimmed ? "Enter a name." : trimmed.length > 80 ? "Use at most 80 characters." : null;
  const go = async () => {
    setTouched(true);
    if (!creating) {
      const study = studies.find((s) => (s.scenario || s.id) === choice);
      if (study && st) st.setStudyId(study.id);
      setScenario(choice);
      closeDialog(choice);
      return;
    }
    if (problem || !st) return;
    setBusy(true);
    setError(null);
    try {
      const made = await st.create({ name: trimmed });
      const target = made.scenario;
      if (!target) throw new Error("The study was created, but the exploration engine did not set up its data. Open Settings to check the engine.");
      setScenario(target);
      bump();
      toast.success(`Study “${made.name}” created. Your changes are kept in it.`);
      closeDialog(target);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  const options = [
    ...studies.map((s) => ({
      value: s.scenario || s.id,
      label: s.name,
      description: [s.model_name, s.use_case_name || s.use_case].filter(Boolean).join(" · ") || "Study without a model yet",
    })),
    ...others.map((s) => ({ value: s.name, label: s.name, description: s.notes || "A data set without a study" })),
    { value: "__new__", label: "Create a new study", description: "Starts from the base data. You can add its model later." },
  ];
  return html`<${Dialog}
    open=${true}
    title=${createOnly ? "New study" : "Keep your change in a study"}
    onClose=${() => closeDialog(null)}
    footer=${html`
      <${Button} variant="secondary" onClick=${() => closeDialog(null)}>Cancel</${Button}>
      <${Button} variant="primary" loading=${busy} onClick=${go}>${creating ? "Create and continue" : "Continue"}</${Button}>
    `}
  >
    <form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); go(); }}>
      <${Callout} kind="info">${reason || "The base data is read-only. Changes are kept in a study, apart from the base data and from other studies."}</${Callout}>
      ${createOnly ? null : html`<${RadioGroup} value=${choice} onChange=${setChoice} options=${options} ariaLabel="Study" />`}
      ${creating
        ? html`<${Field} label="Study name" required error=${touched ? problem : null}>
            <${Input} value=${name} onChange=${setName} maxlength="80" autocomplete="off" onEnter=${go} />
          </${Field}>`
        : null}
      ${error ? html`<${Callout} kind="error">${errorMessage(error)}</${Callout}>` : null}
      <button type="submit" hidden></button>
    </form>
  </${Dialog}>`;
}

function valueText(v, unit) {
  if (v === null || v === undefined) return DASH;
  const text = formatValue(v, 6);
  const u = unit && unit !== "1" ? ` ${unit}` : "";
  return text.length > 80 ? `${text.slice(0, 77)}…${u}` : `${text}${u}`;
}

function ChangesDialog() {
  const { scenario, closeDialog, bump, setScenario } = useScenario();
  const scope = useScopeName(scenario);
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  const [removing, setRemoving] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setState(await air.get(scenarioPath(scenario, "/state")));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [scenario]);
  useEffect(() => {
    load();
  }, [load]);

  const act = async (key, fn, message) => {
    setBusyKey(key);
    setError(null);
    try {
      await fn();
      bump();
      await load();
      if (message) toast.success(message);
    } catch (err) {
      setError(err);
    } finally {
      setBusyKey(null);
    }
  };
  const revert = (kind, id, path) =>
    act(`r:${kind}/${id}/${path || ""}`, () => air.post(scenarioPath(scenario, "/revert"), { kind, id, path: path || null }),
      path ? `Reverted ${fieldLabel(path)}.` : `Reverted ${kindLabel(kind).toLowerCase()} ${id} to the base data.`);
  const restore = (kind, id) =>
    act(`s:${kind}/${id}`, () => air.post(scenarioPath(scenario, "/restore"), { kind, id }), `${kindLabel(kind)} ${id} is back.`);

  // a study's data set is deleted with the study (from the studies list); other data sets can be deleted here
  const deleteDataSet = async () => {
    const ok = await confirm({
      title: `Delete the data set “${scope.name}”?`,
      message: "Its changed documents, its trash and its explorations are deleted. The base data is not affected. This cannot be undone.",
      confirmLabel: "Delete data set",
      danger: true,
    });
    if (!ok) return;
    try {
      await air.del(scenarioPath(scenario), { query: { confirm: true } });
      setScenario(BASE_SCENARIO);
      bump();
      toast.success(`Data set “${scope.name}” deleted.`);
      closeDialog(null);
    } catch (err) {
      setError(err);
    }
  };

  const changes = (state && state.changes) || [];
  const hidden = (state && state.hidden) || [];
  const trash = (state && state.trash) || [];
  const empty = state && !changes.length && !hidden.length && !trash.length;
  const summary = state
    ? [plural(changes.length, "changed document"), hidden.length ? `${fmtInt(hidden.length)} hidden` : null, trash.length ? `${fmtInt(trash.length)} in the trash` : null]
        .filter(Boolean)
        .join(" · ")
    : null;

  return html`<${Dialog}
    open=${true}
    size="lg"
    title=${`Changes in “${scope.name}”`}
    description=${summary || `What ${scope.study ? "this study" : "this data set"} changes compared with the base data.`}
    initialFocus="panel"
    onClose=${() => closeDialog(null)}
    footer=${html`
      ${scope.study
        ? null
        : html`<${Button} variant="danger-ghost" icon="trash-2" onClick=${deleteDataSet}>Delete<span class="hide-mobile"> data set</span></${Button}>`}
      <${Spacer} />
      <${Button} variant="secondary" icon="download" title="Download the changed documents and explorations as a zip file" onClick=${() => download(airUrl(scenarioPath(scenario, "/export")))}>Export<span class="hide-mobile"> (zip)</span></${Button}>
      <${Button} variant="primary" onClick=${() => closeDialog(null)}>Done</${Button}>
    `}
  >
    ${error ? html`<${Callout} kind="error" class="mb-16">${errorMessage(error)}</${Callout}>` : null}
    <${Loading} loading=${loading} label="Loading the changes…">
      ${empty
        ? html`<${EmptyState}
            compact
            icon="git-compare"
            title="No changes yet"
          />`
        : state
          ? html`
              ${changes.length
                ? html`<div class="change-list">
                    ${changes.map((d) => html`<${ChangedDoc} key=${`${d.kind}/${d.id}`} doc=${d} busyKey=${busyKey} onRevert=${revert} onRemove=${() => setRemoving(d)} />`)}
                  </div>`
                : null}
              ${hidden.length
                ? html`<${DocRows}
                    title="Hidden here"
                    note="Base documents left out here; the base data keeps them."
                    rows=${hidden}
                    actionLabel="Show again"
                    actionIcon="eye"
                    busyPrefix="s:"
                    busyKey=${busyKey}
                    onAction=${restore}
                  />`
                : null}
              ${trash.length
                ? html`<${DocRows}
                    title="Trash"
                    note="Documents made here and removed again."
                    rows=${trash}
                    actionLabel="Restore"
                    actionIcon="rotate-ccw"
                    busyPrefix="s:"
                    busyKey=${busyKey}
                    onAction=${restore}
                  />`
                : null}
            `
          : null}
    </${Loading}>
    <${RemoveDocDialog}
      open=${!!removing}
      kind=${removing && removing.kind}
      id=${removing && removing.id}
      onClose=${() => setRemoving(null)}
      onDone=${() => {
        setRemoving(null);
        load();
      }}
    />
  </${Dialog}>`;
}

/** "workloads[6].rate" → "Workloads 7 › rate" (the document path stays in the tooltip). */
function fieldLabel(path) {
  return String(path || "")
    .split(".")
    .map((seg) => seg.replace(/\[(\d+)\]/g, (_, n) => ` ${Number(n) + 1}`).replace(/_/g, " "))
    .map((seg, i) => (i === 0 ? seg.charAt(0).toUpperCase() + seg.slice(1) : seg))
    .join(" › ");
}

function ChangedDoc({ doc, busyKey, onRevert, onRemove }) {
  const userMade = doc.new_document || doc.origin === "user";
  const fields = doc.fields || [];
  const structure = doc.structure || [];
  const columns = [
    { key: "path", label: "Field", render: (f) => html`<span data-tip=${f.path}>${fieldLabel(f.path)}</span>` },
    userMade ? null : { key: "base", label: "Base", align: "right", render: (f) => html`<span class="muted">${valueText(f.base, f.unit)}</span>` },
    { key: "value", label: userMade ? "Value" : "Now", align: "right", render: (f) => html`<span class="cell-strong">${valueText(f.value, f.unit)}</span>` },
    {
      key: "source",
      label: "Source",
      render: (f) =>
        f.source
          ? html`<span class="row gap-6"><${ProvBadge} source=${f.source} reference=${f.ref} /><span class="muted hide-mobile">${SOURCE_LABEL[f.source] || f.source}</span></span>`
          : null,
    },
  ].filter(Boolean);
  if (!userMade) {
    columns.push({
      key: "revert",
      label: "",
      align: "right",
      className: "col-actions",
      render: (f) => html`<${Button}
        size="sm"
        variant="ghost"
        icon="undo-2"
        loading=${busyKey === `r:${doc.kind}/${doc.id}/${f.path}`}
        title=${`Revert ${fieldLabel(f.path)} to the base value`}
        ariaLabel=${`Revert ${fieldLabel(f.path)}`}
        onClick=${() => onRevert(doc.kind, doc.id, f.path)}
      />`,
    });
  }
  return html`<div class="change-doc">
    <div class="change-doc-head">
      <${Badge} variant="outline" size="sm">${kindLabel(doc.kind)}</${Badge}>
      <span class="change-doc-id">${doc.id}</span>
      <${OriginBadge} origin=${userMade ? "user" : "adjusted"} />
      <div class="change-doc-actions">
        ${userMade
          ? html`<${Button} size="sm" variant="ghost" icon="trash-2" onClick=${onRemove}>Move to trash</${Button}>`
          : html`<${Button}
              size="sm"
              variant="ghost"
              icon="undo-2"
              loading=${busyKey === `r:${doc.kind}/${doc.id}/`}
              onClick=${() => onRevert(doc.kind, doc.id, null)}
            >Revert document</${Button}>`}
      </div>
    </div>
    ${structure.length ? html`<ul class="change-structure">${structure.map((s, i) => html`<li key=${i}><${Plain} t=${s} /></li>`)}</ul>` : null}
    ${fields.length ? html`<${Table} dense columns=${columns} rows=${fields} rowKey="path" ariaLabel=${`Changed fields of ${doc.id}`} />` : null}
  </div>`;
}

function DocRows({ title, note, rows, actionLabel, actionIcon, busyPrefix, busyKey, onAction }) {
  return html`<div>
    <h3 class="change-group-title">${title} <span>${note}</span></h3>
    <div class="change-rows">
      ${rows.map(
        (r) => html`<div class="change-row" key=${`${r.kind}/${r.id}`}>
          <div class="change-row-main">
            <${Badge} variant="outline" size="sm">${kindLabel(r.kind)}</${Badge}>
            <span class="mono">${r.id}</span>
            ${r.name && r.name !== r.id ? html`<span class="change-row-name">${r.name}</span>` : null}
          </div>
          <${Button}
            size="sm"
            variant="ghost"
            icon=${actionIcon}
            loading=${busyKey === `${busyPrefix}${r.kind}/${r.id}`}
            onClick=${() => onAction(r.kind, r.id)}
          >${actionLabel}</${Button}>
        </div>`,
      )}
    </div>
  </div>`;
}

export function RemoveDocDialog({ open, kind, id, name, onClose, onDone }) {
  const { scenario, bump } = useScenario();
  const scope = useScopeName(scenario);
  const where = scope.study ? "the study" : "the data set";
  const [impact, setImpact] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !kind || !id) return undefined;
    let alive = true;
    setImpact(null);
    setError(null);
    air
      .get(scenarioPath(scenario, `/docs/${enc(kind)}/${enc(id)}/impact`))
      .then((r) => alive && setImpact(r))
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
    };
  }, [open, kind, id, scenario]);

  const cascade = (impact && impact.cascade) || [];
  // use-case names for the cascade list (the impact answer names documents by id)
  const [ucNames, setUcNames] = useState({});
  useEffect(() => {
    if (!open || !cascade.length) return undefined;
    let alive = true;
    air
      .get(withScenario("/api/ucs", scenario))
      .then((list) => alive && Array.isArray(list) && setUcNames(Object.fromEntries(list.map((u) => [u.id, u.name || u.id]))))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, cascade.length, scenario]);
  const blocking = impact ? (impact.references || []).filter((r) => !cascade.some((c) => c.kind === r.kind && c.id === r.id)) : [];
  const blocked = (impact && impact.blocked) || [];
  const refusal = impact && impact.refusal;
  const hides = impact && impact.action === "hidden";
  const canRemove = impact && !refusal && !blocking.length && !blocked.length;

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await air.del(scenarioPath(scenario, `/docs/${enc(kind)}/${enc(id)}`), {
        query: { confirm: true, cascade: cascade.length > 0 },
      });
      bump();
      toast.success(hides ? `${kindLabel(kind)} ${id} is hidden in “${scope.name}”.` : `${kindLabel(kind)} ${id} moved to the trash.`);
      if (onDone) onDone(result);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const explanation = !impact
    ? null
    : impact.origin === "user"
      ? html`This ${kindLabel(kind).toLowerCase()} was made in ${where} <b>${scope.name}</b>. It moves to the trash there; “Restore” in Review changes brings it back.`
      : impact.origin === "adjusted"
        ? html`This is a base document changed in ${where} <b>${scope.name}</b>. The changed copy moves to the trash and the document is hidden there; “Restore” in Review changes undoes both. The base data does not change.`
        : html`This is a base document. It is hidden in ${where} <b>${scope.name}</b> only; the base data does not change and “Show again” in Review changes brings it back.`;

  return html`<${Dialog}
    open=${open}
    size="sm"
    title=${`${hides ? "Hide" : "Remove"} ${kindLabel(kind || "").toLowerCase()} ${id || ""}`}
    description=${name && name !== id ? name : null}
    onClose=${onClose}
    footer=${html`
      <${Button} variant="secondary" onClick=${onClose}>Cancel</${Button}>
      <${Button} variant="danger" loading=${busy} disabled=${!canRemove} onClick=${remove}>${hides ? (scope.study ? "Hide in this study" : "Hide here") : "Move to trash"}</${Button}>
    `}
  >
    ${error ? html`<${Callout} kind="error" class="mb-12">${errorMessage(error)}</${Callout}>` : null}
    <${Loading} loading=${!impact && !error} label="Checking what uses it…">
      ${impact
        ? html`<div class="stack gap-12">
            ${refusal
              ? html`<${Callout} kind="error" title="It cannot be removed"><${Plain} t=${refusal} /></${Callout}>`
              : html`<p class="dialog-text">${explanation}</p>`}
            ${cascade.length
              ? html`<${Callout} kind="warning" title=${`Used by ${cascade.map((c) => c.name || ucNames[c.id] || c.id).join(", ")}`}>
                  Removing it also unassigns it there: those use cases get an adjusted copy without it, which you can revert in Review changes.
                </${Callout}>`
              : null}
            ${blocking.length
              ? html`<${Callout} kind="error" title="Still referenced">
                  ${blocking.map((r) => `${kindLabel(r.kind)} ${r.id}`).join(", ")} refer to it: change or remove those first.
                </${Callout}>`
              : null}
            ${blocked.map((b, i) => html`<${Callout} key=${i} kind="error"><${Plain} t=${b.reason} /></${Callout}>`)}
          </div>`
        : null}
    </${Loading}>
  </${Dialog}>`;
}
