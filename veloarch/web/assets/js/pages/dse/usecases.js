// Library › Use cases: every use case of the current data scope as cards (#/library/usecases) and one use case
// with three tabs (#/library/usecases/<uc>/profile|requirements|workloads): its heat map, function needs,
// constraints and findings; its requirements with filters; its workloads with rate, deadline and channel editing in
// study data. New / edit / duplicate open the use-case wizard (uc_wizard.js). All data comes from the exploration
// engine's API (/airchitec/api/ucs…); writes go to the study data of the current scope.
import { html, useMemo, useState } from "../../lib/preact.js";
import { errorMessage } from "../../lib/api.js";
import { navigate } from "../../lib/router.js";
import { DASH, fmtInt, fmtNum, isNum, plural } from "../../lib/format.js";
import { useScenario } from "../../lib/store.js";
import { OriginBadge, ProvBadge, ProvLegend, Quantity, RemoveDocDialog, TrustChip, useAirData, useScenarioWrite } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  Details,
  Dialog,
  EmptyState,
  ErrorPanel,
  Field,
  Icon,
  IconButton,
  InfoTip,
  KeyValue,
  Loading,
  Menu,
  NumberInput,
  PageHeader,
  RadioGroup,
  SearchInput,
  Segmented,
  Select,
  Stat,
  Table,
  Tabs,
  confirm,
  icon,
  toast,
} from "../../lib/components.js";
import {
  HeatmapPanel,
  PlainText,
  UcCard,
  cardHref,
  critLabel,
  deadlineText,
  dnnWorkloads,
  keyClasses,
  rateText,
  topCriteria,
  ucHref,
  useUcDetails,
  useUcList,
  valueWords,
  workloadHref,
  words,
} from "./uc_common.js";

const enc = encodeURIComponent;
const TABS = ["profile", "requirements", "workloads"];
const WRITE_REASON = "Use cases are changed in the data of a study, never in the base data.";

export default function UseCasesPage({ params }) {
  if (params && params.uc) return html`<${UseCasePage} key=${params.uc} uc=${params.uc} tab=${params.tab} />`;
  return html`<${UseCaseList} />`;
}

// ------------------------------------------------------------------------------------------------ list
function NewUseCaseDialog({ open, ucs, onClose }) {
  const [way, setWay] = useState("describe");
  const [from, setFrom] = useState("");
  const source = from || (ucs[0] && ucs[0].id) || "";
  const go = () => {
    onClose();
    navigate(way === "copy" && source ? ucHref.copy(source) : ucHref.create());
  };
  return html`<${Dialog}
    open=${open}
    size="md"
    title="New use case"
    description="Saved in the open study's data."
    onClose=${onClose}
    footer=${html`<${Button} onClick=${onClose}>Cancel</${Button}>
      <${Button} variant="primary" iconRight="arrow-right" disabled=${way === "copy" && !source} onClick=${go}>Continue</${Button}>`}
  >
    <div class="stack gap-16">
      <${RadioGroup}
        cards
        value=${way}
        onChange=${setWay}
        ariaLabel="How to start"
        options=${[
          {
            value: "describe",
            label: "Describe it",
            description: "Step by step, from scratch.",
          },
          {
            value: "copy",
            label: "Duplicate a use case",
            description: "Start from an existing one.",
            disabled: !ucs.length,
          },
        ]}
      />
      ${way === "copy"
        ? html`<${Field} label="Use case to duplicate">
            <${Select} value=${source} onChange=${setFrom} options=${ucs.map((u) => ({ value: u.id, label: u.name || u.id }))} />
          </${Field}>`
        : null}
    </div>
  </${Dialog}>`;
}

function UseCaseList() {
  const { needScenario } = useScenario();
  const list = useUcList();
  const ucs = list.data || [];
  const details = useUcDetails(ucs.map((u) => u.id));
  const [text, setText] = useState("");
  const [show, setShow] = useState("all");
  const [chooser, setChooser] = useState(false);

  const rows = useMemo(() => {
    const t = text.trim().toLowerCase();
    return ucs.filter((u) => {
      if (show === "ready" && (u.incomplete || []).length) return false;
      if (show === "incomplete" && !(u.incomplete || []).length) return false;
      if (!t) return true;
      return `${u.id} ${u.name} ${u.owner_label || u.owner || ""} ${u.status || ""}`.toLowerCase().includes(t);
    });
  }, [ucs, text, show]);
  const incompleteCount = ucs.filter((u) => (u.incomplete || []).length).length;

  const startNew = async () => {
    const name = await needScenario(WRITE_REASON);
    if (name) setChooser(true);
  };

  return html`<${PageHeader}
      title="Use cases"
      description="Requirements and workloads of each use case"
      actions=${html`<${Button} variant="primary" icon="plus" onClick=${startNew}>New use case</${Button}>`}
    />
    ${list.error && !list.data
      ? html`<${ErrorPanel} title="The use cases could not be loaded" error=${list.error} onRetry=${list.reload} />`
      : !list.data
        ? html`<${Loading} label="Loading the use cases…" />`
        : !ucs.length
          ? html`<${EmptyState}
              icon="target"
              title="No use cases yet"
              action=${html`<${Button} variant="primary" icon="plus" onClick=${startNew}>New use case</${Button}>`}
            />`
          : html`<div class="toolbar uc-toolbar">
                <${SearchInput} value=${text} onChange=${setText} placeholder="Search use cases" ariaLabel="Search use cases" />
                <${Segmented}
                  size="sm"
                  value=${show}
                  onChange=${setShow}
                  ariaLabel="Show"
                  options=${[
                    { value: "all", label: `All ${ucs.length}` },
                    { value: "ready", label: `Ready ${ucs.length - incompleteCount}` },
                    { value: "incomplete", label: `Incomplete ${incompleteCount}`, disabled: !incompleteCount },
                  ]}
                />
              </div>
              <${Loading} loading=${list.loading}>
                ${rows.length
                  ? html`<div class="uc-grid">
                      ${rows.map((u) => html`<${UcCard} key=${u.id} u=${u} detail=${details.details[u.id]} href=${ucHref.page(u.id)} />`)}
                    </div>`
                  : html`<${EmptyState}
                      compact
                      icon="search"
                      title="No use case matches"
                      action=${html`<${Button} size="sm" onClick=${() => {
                        setText("");
                        setShow("all");
                      }}>Show all</${Button}>`}
                    />`}
              </${Loading}>`}
    <${NewUseCaseDialog} open=${chooser} ucs=${ucs} onClose=${() => setChooser(false)} />`;
}

// ------------------------------------------------------------------------------------------------ one use case
const BUILT_TEXT =
  "Heat-map and requirement values come from the source documents of the use case; its classes, constraints, function needs and workloads are derived by rules or are assumptions.";

function describe(profile) {
  const d = (profile && profile.description) || "";
  if (!d) return null;
  if (/^Built by\b/.test(d)) return BUILT_TEXT;
  return html`<${PlainText} t=${d} />`;
}

function hostLine(host) {
  if (!host) return null;
  const others = (host.operating_points || []).filter((o) => !o.nominal);
  const nominal = (host.operating_points || []).find((o) => o.nominal);
  return html`<div class="stack gap-4">
    <span><a href=${cardHref(host.id)}>${host.name || host.id}</a></span>
    ${host.frequency
      ? html`<span class="small muted">Clock <${Quantity} q=${host.frequency} />${nominal && others.length
          ? html`<${InfoTip} text=${`Runs at its ${nominal.name} operating point; the exploration also tries ${others.map((o, i) => `${i ? " and " : ""}${o.name} (${fmtNum(o.clock_mhz, 4)} MHz)`).join("")}.`} />`
          : null}</span>`
      : null}
  </div>`;
}

function UseCasePage({ uc, tab }) {
  const { needScenario } = useScenario();
  // the list first: a use case that is not in the current data shows "not found" without a failing request
  const list = useUcList();
  const exists = list.data ? list.data.some((u) => u.id === uc) : null;
  const detail = useAirData(`/api/ucs/${enc(uc)}`, { enabled: exists === true });
  const { data, loading } = detail;
  const error = exists === false ? Object.assign(new Error("Not found."), { status: 404 }) : detail.error || (list.error && !list.data ? list.error : null);
  const reload = () => (list.error ? list.reload() : detail.reload());
  const [removing, setRemoving] = useState(false);
  const current = TABS.includes(tab) ? tab : "profile";
  const crumbs = [{ label: "Use cases", href: ucHref.list() }];

  if (error && (!data || exists === false)) {
    if (error.status === 404) {
      return html`<${PageHeader} title="Use case not found" breadcrumb=${crumbs} />
        <${EmptyState}
          icon="target"
          title="Not in the current data"
          description="Removed, or only in another study's data."
          action=${html`<${Button} href=${ucHref.list()} icon="arrow-left">All use cases</${Button}>`}
        />`;
    }
    return html`<${PageHeader} title="Use case" breadcrumb=${crumbs} />
      <${ErrorPanel} title="The use case could not be loaded" error=${error} onRetry=${reload} />`;
  }
  if (!data) return html`<${PageHeader} title="Use case" breadcrumb=${crumbs} /><${Loading} label="Loading the use case…" />`;

  const p = data.profile || {};
  const workloads = data.workloads || [];
  const requirements = p.requirements || [];
  const needs = p.function_needs || [];
  const requiredNeeds = needs.filter((n) => n.kind === "required").length;
  const dnn = dnnWorkloads(data).length;

  const guard = async (fn) => {
    const name = await needScenario(WRITE_REASON);
    if (name) fn(name);
  };
  const menu = [
    { label: "Duplicate", icon: icon("copy"), onClick: () => guard(() => navigate(ucHref.copy(p.id))) },
    { divider: true },
    {
      label: data.origin === "base" ? "Hide in this study" : "Remove",
      icon: icon(data.origin === "base" ? "eye-off" : "trash-2"),
      danger: true,
      onClick: () => guard(() => setRemoving(true)),
    },
  ];
  const go = (t) => navigate(ucHref.page(p.id, t).slice(1), { replace: true });

  return html`<${PageHeader}
      title=${p.name || p.id}
      breadcrumb=${crumbs}
      meta=${html`
        ${data.owner_label || (p.owner && p.owner.value) ? html`<span class="row gap-4"><span>Owner</span><${Badge}>${data.owner_label || p.owner.value}</${Badge}></span>` : null}
        ${p.status && p.status.value ? html`<span class="row gap-4"><span>Status</span><${Badge} variant="outline">${String(p.status.value).toLowerCase()}</${Badge}></span>` : null}
        <${OriginBadge} origin=${data.origin} />
        <${TrustChip} trust=${data.trust} />
        ${!data.has_register && data.origin === "adjusted"
          ? html`<${InfoTip} text="Changed value by value in this study. The wizard edits only use cases it created; duplicate it to describe a variant." />`
          : null}
      `}
      actions=${html`
        ${data.has_register
          ? html`<${Button} icon="pencil" onClick=${() => guard(() => navigate(ucHref.edit(p.id)))}>Edit</${Button}>`
          : html`<${Button} icon="copy" onClick=${() => guard(() => navigate(ucHref.copy(p.id)))}>Duplicate</${Button}>`}
        <${Menu} items=${data.has_register ? menu : menu.slice(2)} label="More actions for this use case" variant="secondary" size="md" />
      `}
    />
    ${(data.incomplete || []).length
      ? html`<${Callout} kind="warning" title="Incomplete: it cannot be explored yet" class="mb-24">
          <${Details} summary=${plural(data.incomplete.length, "reason")}>
            <ul class="plain-list">${data.incomplete.map((r, i) => html`<li key=${i}><${PlainText} t=${r} /></li>`)}</ul>
          </${Details}>
        </${Callout}>`
      : null}
    <div class="stat-grid mb-24">
      <${Stat} label="Workloads" icon="layers" value=${fmtInt(workloads.length)} title=${dnn ? `${plural(dnn, "neural network")} among them` : "No neural network among them"} />
      <${Stat} label="Requirements" icon="list-checks" value=${fmtInt(requirements.length)} title=${`${plural(requirements.filter((r) => (r.filters || []).length).length, "hard filter")} for the designs`} />
      <${Stat} label="Function needs" icon="puzzle" value=${fmtInt(needs.length)} title=${`${fmtInt(requiredNeeds)} required, ${fmtInt(needs.length - requiredNeeds)} preferred`} />
      <${Stat}
        label="Host core clock"
        icon="cpu"
        value=${data.host && data.host.frequency && isNum(data.host.frequency.value) ? fmtNum(data.host.frequency.value, 4) : null}
        unit=${data.host && data.host.frequency ? data.host.frequency.unit : null}
        title=${data.host ? data.host.name || data.host.id : "No host core"}
      />
    </div>
    <${Tabs}
      ariaLabel="Use case views"
      value=${current}
      onChange=${go}
      tabs=${[
        { id: "profile", label: "Profile", icon: "chart-bar" },
        { id: "requirements", label: "Requirements", icon: "list-checks", count: requirements.length },
        { id: "workloads", label: "Workloads", icon: "layers", count: workloads.length },
      ]}
    />
    <div class="tab-panel">
      <${Loading} loading=${loading}>
        ${current === "profile"
          ? html`<${ProfileTab} data=${data} />`
          : current === "requirements"
            ? html`<${RequirementsTab} data=${data} />`
            : html`<${WorkloadsTab} data=${data} reload=${reload} />`}
      </${Loading}>
    </div>
    <${RemoveDocDialog}
      open=${removing}
      kind="uc_profile"
      id=${p.id}
      name=${p.name}
      onClose=${() => setRemoving(false)}
      onDone=${() => {
        // replace (synchronous): the page leaves before the data reload would ask for the removed use case
        navigate(ucHref.list(), { replace: true });
        setRemoving(false);
      }}
    />`;
}

// ------------------------------------------------------------------------------------------------ profile tab
function ProfileTab({ data }) {
  const p = data.profile || {};
  const classes = keyClasses(p, 12);
  return html`<div class="stack gap-24">
    <div class="grid-2 uc-facts">
      <${Card} title="Platform and host core">
        <${KeyValue}
          items=${[
            ["Platform", data.platform ? words(data.platform) : null],
            (data.alt_platforms || []).length ? ["Alternatives", data.alt_platforms.map(words).join(", ")] : null,
            ["Host core", hostLine(data.host)],
          ]}
        />
      </${Card}>
      <${Card} title=${html`Classes<${InfoTip} text="Budgets and capabilities the rules derive from the heat map." />`}>
        ${classes.length
          ? html`<${KeyValue} dense items=${classes.map((c) => [c.label, html`<span class="nowrap">${c.value} <${ProvBadge} q=${c.q} /></span>`])} />`
          : html`<p class="muted small">No classes are derived for this use case.</p>`}
      </${Card}>
    </div>
    <${HeatmapPanel} profile=${p} />
    <div class="stack gap-8">
      <${Details} class="uc-details-flush" summary="Function needs" meta=${fmtInt((p.function_needs || []).length)}><${NeedsCard} p=${p} km=${data.keyword} /></${Details}>
      <${Details} class="uc-details-flush" summary="Constraints" meta=${fmtInt((p.constraints || []).length)}><${ConstraintsCard} p=${p} km=${data.keyword} /></${Details}>
      <${Details} class="uc-details-flush" summary="Findings" meta=${fmtInt((p.findings || []).length)}><${FindingsCard} p=${p} /></${Details}>
      <${Details} summary="About this use case">
        <div class="stack gap-12 small">
          ${describe(p) ? html`<p>${describe(p)}</p>` : null}
          <div class="row row-wrap gap-8 muted"><span>Sources of the values:</span><${ProvLegend} /></div>
        </div>
      </${Details}>
    </div>
  </div>`;
}

const KEYWORD = "Selected by keyword rule";
function KeywordMark({ mark, km }) {
  if (!mark) return null;
  return html`<${Badge} size="sm" variant="outline" title="A keyword rule on the requirement text selected this">${km && km.mark ? words(km.mark) : KEYWORD}</${Badge}>`;
}

function derivedFrom(list) {
  return (list || []).map((x) => (/^\d+$/.test(x) ? x : critLabel(x))).join(", ");
}

function NeedsCard({ p, km }) {
  const k = km || { needs: {} };
  const rows = p.function_needs || [];
  const columns = [
    {
      key: "function",
      label: "Function",
      sortable: true,
      render: (n) => html`<span class="nowrap">${words(n.function)} <${ProvBadge} q=${n.provenance} /></span>`,
    },
    { key: "category", label: "Category", sortable: true, render: (n) => words(n.category) },
    {
      key: "kind",
      label: "Kind",
      sortable: true,
      render: (n) => (n.kind === "required" ? html`<${Badge} variant="solid" size="sm">required</${Badge}>` : html`<${Badge} size="sm">${n.kind}</${Badge}>`),
    },
    {
      key: "targets",
      label: "Targets",
      render: (n) => {
        const t = Object.entries(n.targets || {});
        if (!t.length) return html`<span class="dash">${DASH}</span>`;
        return html`<div class="stack gap-0">${t.map(
          ([key, v]) => html`<span key=${key} class="nowrap">${words(key)} ${valueWords(v && v.value !== undefined ? v.value : v)}${v && v.unit && v.unit !== "1" ? ` ${v.unit}` : ""} <${ProvBadge} q=${v} /></span>`,
        )}</div>`;
      },
    },
    {
      key: "derived",
      label: "Derived from",
      render: (n) => html`<div class="stack gap-4 cell-start"><span class="small">${derivedFrom(n.derived_from) || DASH}</span><${KeywordMark} mark=${k.needs && k.needs[n.need_id]} km=${k} /></div>`,
    },
  ];
  return html`<${Card} padded=${false}>
    <${Table} columns=${columns} rows=${rows} rowKey="need_id" empty="This use case has no function needs." ariaLabel="Function needs" />
  </${Card}>`;
}

function ConstraintsCard({ p, km }) {
  const k = km || { constraints: {} };
  const rows = p.constraints || [];
  const columns = [
    { key: "name", label: "Constraint", sortable: true, render: (c) => words(c.name) },
    {
      key: "value",
      label: "Value",
      render: (c) => html`<span class="nowrap"><strong>${valueWords(c.value && c.value.value)}</strong>${c.value && c.value.unit && c.value.unit !== "1" ? ` ${c.value.unit}` : ""} <${ProvBadge} q=${c.value} /></span>`,
    },
    {
      key: "derived",
      label: "Derived from",
      render: (c) => html`<div class="stack gap-4 cell-start"><span class="small">${derivedFrom(c.derived_from) || DASH}</span><${KeywordMark} mark=${k.constraints && k.constraints[c.constraint_id]} km=${k} /></div>`,
    },
  ];
  return html`<${Card} padded=${false}>
    <${Table} columns=${columns} rows=${rows} rowKey=${(c, i) => `${c.constraint_id}-${i}`} empty="This use case has no constraints." ariaLabel="Constraints" />
  </${Card}>`;
}

function FindingsCard({ p }) {
  const rows = p.findings || [];
  const columns = [
    {
      key: "severity",
      label: "Severity",
      width: 110,
      render: (f) =>
        f.severity === "error"
          ? html`<span class="status status-error"><${Icon} name="circle-x" size=${14} />Error</span>`
          : html`<span class="status status-warning"><${Icon} name="triangle-alert" size=${14} />${words(f.severity || "warning")}</span>`,
    },
    { key: "location", label: "Where", render: (f) => html`<span class="mono small">${f.location || DASH}</span>` },
    { key: "description", label: "What", render: (f) => html`<${PlainText} t=${f.description} />` },
    { key: "effect", label: "Effect", render: (f) => html`<${PlainText} class="muted" t=${f.effect} />` },
  ];
  return html`<${Card} padded=${false}>
    ${rows.length
      ? html`<${Table} columns=${columns} rows=${rows} rowKey="finding_id" ariaLabel="Findings" />`
      : html`<${EmptyState} bare compact icon="circle-check" title="No findings" />`}
  </${Card}>`;
}

// ------------------------------------------------------------------------------------------------ requirements tab
const EXT_ICON = { yes: icon("check"), no: icon("x") };

function IsaCard({ isa }) {
  if (!isa) return null;
  const base = (isa.base && isa.base.value) || [];
  const groups = {};
  for (const e of isa.extensions || []) (groups[e.status] = groups[e.status] || []).push(e);
  const order = Object.keys(groups).sort((a, b) => (a === "yes" ? -1 : b === "yes" ? 1 : a === "no" ? 1 : b === "no" ? -1 : a.localeCompare(b)));
  return html`<${Card} title="Instruction set">
    <${KeyValue}
      items=${[
        ["Base ISA", html`<span class="row row-wrap gap-6">${base.map((b) => html`<${Badge} key=${b} variant="solid" mono>${b}</${Badge}>`)}<${ProvBadge} q=${isa.base} /></span>`],
        ...order.map((status) => [
          status === "yes" ? "Extensions: yes" : status === "no" ? "Extensions: no" : `Extensions: ${words(status).toLowerCase()}`,
          html`<span class="row row-wrap gap-6">${groups[status].map(
            (e) => html`<${Badge} key=${e.name} variant=${status === "yes" ? "outline" : "subtle"} mono icon=${EXT_ICON[status] || icon("circle-help")}>${e.name}</${Badge}>`,
          )}</span>`,
        ]),
      ]}
    />
  </${Card}>`;
}

function filterText(f) {
  const v = Array.isArray(f.value) ? f.value.join(", ") : typeof f.value === "object" ? JSON.stringify(f.value) : String(f.value);
  return `${f.subject} ${f.op} ${v}`;
}

function RequirementsTab({ data }) {
  const p = data.profile || {};
  const km = data.keyword || { requirements: [], filters: {}, mark: "" };
  const all = p.requirements || [];
  const [text, setText] = useState("");
  const [interp, setInterp] = useState("");
  const [kwOnly, setKwOnly] = useState(false);
  const kw = new Set(km.requirements || []);
  const kinds = useMemo(() => {
    const counts = {};
    for (const r of all) counts[r.interpretation || "other"] = (counts[r.interpretation || "other"] || 0) + 1;
    return Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]));
  }, [all]);
  const t = text.trim().toLowerCase();
  const rows = all.filter(
    (r) =>
      (!interp || (r.interpretation || "other") === interp) &&
      (!kwOnly || kw.has(r.req_id)) &&
      (!t || `${r.req_id} ${r.name} ${r.description}`.toLowerCase().includes(t)),
  );
  const columns = [
    {
      key: "name",
      label: "Requirement",
      sortable: true,
      sortValue: (r) => r.name,
      render: (r) => html`<div class="stack gap-0 req-cell">
        <span class="row gap-6"><span class="strong">${r.name}</span><${ProvBadge} q=${r.provenance} /></span>
        <span class="small muted mono">${r.req_id}</span>
        ${r.description ? html`<span class="small muted req-desc">${r.description}</span>` : null}
      </div>`,
    },
    { key: "interpretation", label: "Read as", sortable: true, render: (r) => html`<${Badge} size="sm">${words(r.interpretation || "other")}</${Badge}>` },
    {
      key: "filters",
      label: "Hard filters and preferences",
      render: (r) => {
        const f = r.filters || [];
        const pr = r.preferences || [];
        if (!f.length && !pr.length) return html`<span class="dash">${DASH}</span>`;
        return html`<div class="stack gap-4 cell-start">
          ${f.map((x) => html`<span key=${x.filter_id} class="row gap-6"><code class="code-chip">${filterText(x)}</code><${ProvBadge} q=${x.provenance} /><${KeywordMark} mark=${km.filters && km.filters[x.filter_id]} km=${km} /></span>`)}
          ${pr.map((x, i) => html`<span key=${`p${i}`} class="row gap-6 muted"><span class="small">preferred</span><code class="code-chip">${filterText(x)}</code></span>`)}
        </div>`;
      },
    },
    {
      key: "selected_by",
      label: "Selected by",
      render: (r) => html`<div class="stack gap-4 cell-start">${r.selected_by ? html`<span class="small mono muted">${r.selected_by}</span>` : html`<span class="dash">${DASH}</span>`}${kw.has(r.req_id) ? html`<${KeywordMark} mark=${km.mark || KEYWORD} km=${km} />` : null}</div>`,
    },
    { key: "status", label: "Status", sortable: true, render: (r) => (r.status ? String(r.status).toLowerCase() : DASH) },
  ];
  const unassigned = (p.not_assigned_requirements || []).length;
  return html`<div class="stack gap-24">
    <${IsaCard} isa=${p.isa} />
    <${Card} title=${html`Requirements<${InfoTip} text="Each requirement as the rules read it: hard filters remove designs, preferences are recorded." />`} padded=${false}>
      <div class="card-toolbar">
        <${SearchInput} value=${text} onChange=${setText} placeholder="Search requirements" ariaLabel="Search requirements" />
        <${Select}
          size="sm"
          value=${interp}
          onChange=${setInterp}
          aria-label="Read as"
          options=${[{ value: "", label: `Every reading (${all.length})` }, ...kinds.map(([k, n]) => ({ value: k, label: `${words(k)} (${n})` }))]}
        />
        ${kw.size ? html`<${Checkbox} checked=${kwOnly} onChange=${setKwOnly} label=${`Only those selected by keyword rule (${kw.size})`} />` : null}
        <span class="spacer"></span>
        <span class="small muted">${fmtInt(rows.length)} of ${fmtInt(all.length)} shown</span>
      </div>
      <${Table}
        columns=${columns}
        rows=${rows}
        rowKey="req_id"
        stickyHeader
        maxHeight=${720}
        empty=${all.length ? "No requirement matches the filters." : "This use case has no requirements."}
        ariaLabel="Requirements"
      />
    </${Card}>
    ${unassigned ? html`<p class="small muted">${plural(unassigned, "IP-level requirement")} not marked for any use case<${InfoTip} text="Approved requirements at IP level that the source marks for no use case; listed there for context only." /></p>` : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ workloads tab
function EditValueDialog({ edit, onClose, onSaved }) {
  const write = useScenarioWrite();
  const [value, setValue] = useState(edit ? edit.value : null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!edit) return null;
  const save = async () => {
    if (!isNum(value) || value <= 0) {
      setError(new Error(`Enter a ${edit.label.toLowerCase()} greater than 0.`));
      return;
    }
    if (edit.integer && !Number.isInteger(value)) {
      setError(new Error("Enter a whole number."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await write("/edit", { kind: "uc_profile", id: edit.uc, path: edit.path, value, unit: edit.unit }, { reason: WRITE_REASON });
      if (result !== null) {
        toast.success(`${edit.label} of ${edit.workload} saved in the study data.`);
        onSaved();
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return html`<${Dialog}
    open=${!!edit}
    size="sm"
    title=${`Change the ${edit.label.toLowerCase()}`}
    description=${`${edit.workload} in this use case`}
    onClose=${onClose}
    initialFocus="input"
    footer=${html`<${Button} onClick=${onClose}>Cancel</${Button}><${Button} variant="primary" loading=${busy} onClick=${save}>Save</${Button}>`}
  >
    <div class="stack gap-12">
      ${error ? html`<${Callout} kind="error">${errorMessage(error)}</${Callout}>` : null}
      <${Field} label=${edit.label} hint=${edit.hint}>
        <${NumberInput} value=${value} onChange=${setValue} min=${0} step=${edit.integer ? 1 : "any"} integer=${edit.integer} unit=${edit.unitLabel} />
      </${Field}>
      <p class="small muted">Saved in the study data only.</p>
    </div>
  </${Dialog}>`;
}

function WorkloadsTab({ data, reload }) {
  const write = useScenarioWrite();
  const [edit, setEdit] = useState(null);
  const p = data.profile || {};
  const rows = data.workloads || [];
  const wizardMade = !!data.has_register;

  const unassign = async (w) => {
    const ok = await confirm({
      title: `Unassign ${w.ref}?`,
      message: `The workload no longer runs in ${p.name || p.id} in this study's data: its entry, rate and deadline here are removed. The workload itself stays in the library.`,
      confirmLabel: "Unassign",
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await write("/unassign", { uc: p.id, workload: w.ref }, { reason: WRITE_REASON });
      if (result !== null) toast.success(`${w.ref} is no longer assigned to ${p.name || p.id}.`);
    } catch (err) {
      toast.error(errorMessage(err), { title: "Could not unassign the workload" });
    }
  };

  const editRate = (w) =>
    setEdit({
      uc: p.id,
      workload: w.ref,
      label: "Rate",
      path: `workloads[${w.index}].rate`,
      unit: (w.rate && w.rate.unit) || "1/s",
      unitLabel: "/s",
      value: w.rate && isNum(w.rate.value) ? w.rate.value : null,
      hint: "Inferences or runs per second.",
    });
  const editDeadline = (w) =>
    setEdit({
      uc: p.id,
      workload: w.ref,
      label: "Deadline",
      path: `workloads[${w.index}].deadline`,
      unit: (w.deadline && w.deadline.unit) || "ms",
      unitLabel: "ms",
      value: w.deadline && isNum(w.deadline.value) ? w.deadline.value : null,
      hint: "Time allowed for one run, in milliseconds.",
    });
  const editChannels = (w, ci) =>
    setEdit({
      uc: p.id,
      workload: `${w.ref} › ${ci.item}`,
      label: "Channels",
      path: `workloads[${w.index}].channels.${ci.item}`,
      unit: "1",
      unitLabel: "channels",
      integer: true,
      value: ci.channels && isNum(ci.channels.value) ? ci.channels.value : null,
      hint: "Number of channels of this network item in this use case.",
    });

  const columns = [
    {
      key: "ref",
      label: "Workload",
      render: (w) => html`<div class="stack gap-0">
        <span class="row gap-6"><a href=${workloadHref(w.ref)} class="strong">${w.ref}</a><${ProvBadge} q=${w.provenance} /></span>
        <span class="small muted">${w.layers > 0 ? `Neural network · ${plural(w.layers, "layer")}` : plural(w.work_items || 0, "work item")}</span>
      </div>`,
    },
    {
      key: "role",
      label: "Role",
      render: (w) => html`<${Badge} size="sm" variant=${w.role === "primary" ? "solid" : "outline"}>${w.role}</${Badge}>`,
    },
    {
      key: "rate",
      label: "Rate",
      render: (w) => {
        if (!w.rate && !(w.layers > 0)) {
          return html`<div class="stack gap-4">
            <span class="small muted">Rates per work item</span>
            ${(w.at_boot || []).length ? html`<span class="small"><strong>At boot:</strong> <span class="muted">${w.at_boot.join(", ")} run once per boot</span></span>` : null}
            ${(w.channel_items || []).map(
              (ci) => html`<div key=${ci.item} class="row row-wrap gap-4 small">
                <span>${ci.item}:</span>
                <span class="num">${fmtNum(ci.rate_per_channel && ci.rate_per_channel.value, 4)} ${ci.unit}</span><span class="muted">per channel ×</span>
                <span class="num">${fmtNum(ci.channels && ci.channels.value, 4)}</span>
                ${!wizardMade
                  ? html`<${IconButton} icon="pencil" size="sm" label=${`Change the channels of ${ci.item}`} onClick=${() => editChannels(w, ci)} />`
                  : null}
                <span class="muted">= <strong class="num">${fmtNum(ci.total, 4)} ${ci.unit}</strong></span>
              </div>`,
            )}
          </div>`;
        }
        return html`<div class="stack gap-0">
          <span class="row gap-4 nowrap"><span class="num">${rateText(w.rate)}</span><${ProvBadge} q=${w.rate} /><${IconButton} icon="pencil" size="sm" label=${`Change the rate of ${w.ref}`} onClick=${() => editRate(w)} /></span>
          <span class="small muted">${w.rate ? (w.rate_from === "workload" ? "From the workload" : "Set for this use case") : "Not set"}</span>
        </div>`;
      },
    },
    {
      key: "deadline",
      label: "Deadline",
      render: (w) =>
        w.layers > 0 || w.deadline
          ? html`<span class="row gap-4 nowrap"><span class="num">${deadlineText(w.deadline)}</span><${ProvBadge} q=${w.deadline} /><${IconButton} icon="pencil" size="sm" label=${`Change the deadline of ${w.ref}`} onClick=${() => editDeadline(w)} /></span>`
          : html`<span class="dash">${DASH}</span>`,
    },
    {
      key: "why",
      label: "Why it runs here",
      render: (w) =>
        /^\s*assigned in scenario\b/i.test(w.rationale || "")
          ? html`<span class="small muted">Assigned in this study's data</span>`
          : html`<${PlainText} class="small muted clamp-2" t=${w.rationale} />`,
    },
    {
      key: "actions",
      label: "",
      align: "right",
      width: 110,
      render: (w) => html`<${Button} size="sm" variant="ghost" icon="unlink" onClick=${() => unassign(w)}>Unassign</${Button}>`,
    },
  ];
  return html`<div class="stack gap-16">
    <${Card} title=${html`Workloads<${InfoTip} text="A rate or deadline changed here applies to this use case only, in the study data." />`} padded=${false}>
      <${Table} columns=${columns} rows=${rows} rowKey="index" empty="No workload is assigned to this use case." ariaLabel="Workloads of the use case" />
    </${Card}>
    <p class="small muted">Assign more in <a href="#/library/workloads">Workloads</a>.${wizardMade ? html`<${InfoTip} text="Channel counts of a use case made with the wizard are fixed by its workloads." />` : null}</p>
    <${EditValueDialog}
      key=${edit ? edit.path : "none"}
      edit=${edit}
      onClose=${() => setEdit(null)}
      onSaved=${() => {
        setEdit(null);
        reload();
      }}
    />
  </div>`;
}
