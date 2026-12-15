/**
 * Library › Across use cases › Families: compute a platform family as a background job (progress, cancel,
 * re-attach after a reload), list the families of the scope and open one: cost of the three views side by side,
 * then per view the members, the assignment of use cases, the superset core and the engine's report.
 * Data: POST /api/jobs/family, GET /api/families, GET /api/families/{name}, GET /api/names of the exploration engine.
 */
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { air, downloadBlob, withScenario } from "../../lib/api.js";
import { href, navigate, setQuery } from "../../lib/router.js";
import { DASH, fmtNum, fmtPct, isNum, plural } from "../../lib/format.js";
import { JobProgress, useJob } from "../../lib/jobs.js";
import { Plain, PointName, TrustChip, plain } from "../../lib/airchitec.js";
import { Chart } from "../../lib/charts.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  ColumnsMenu,
  Details,
  EmptyState,
  ErrorPanel,
  Field,
  Input,
  Loading,
  SafeHtml,
  Section,
  Stat,
  Table,
  Tabs,
  IconButton,
  InfoTip,
  confirm,
  icon,
  toast,
  visibleColumns,
} from "../../lib/components.js";
import {
  StatusMark,
  UcIds,
  UcName,
  durationText,
  fetchNames,
  fmtScore,
  invalidateShared,
  markdownToHtml,
  ucParts,
  useProfile,
  useShared,
} from "./across_common.js";
import { useShownColumns } from "./data_common.js";

const enc = encodeURIComponent;
const NAME_RX = /^[A-Za-z0-9_-]{1,80}$/;
const VIEWS = {
  whole: { label: "Whole architectures", short: "Whole architectures", desc: "Each member is a complete design, cores included." },
  core_per_uc: { label: "Core per use case", short: "Core per use case", desc: "The accelerators and the non-AI subsystem are shared; each use case keeps its own core." },
  superset_core: { label: "Superset core", short: "Superset core", desc: "One core per base instruction set serves all the use cases that share it." },
};
const variantOf = (d) => d.variant || (d.own_core ? "core_per_uc" : "whole");
const mm2 = (v) => (isNum(v) ? `${fmtNum(v)} mm²` : DASH);
const signedMm2 = (v) => (isNum(v) ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtNum(Math.abs(v))} mm²` : DASH);
const familyKey = (scenario, rev, name) => `family|${scenario}|${rev}|${name}`;
const loadFamily = (scenario, name) => air.get(withScenario(`/api/families/${enc(name)}`, scenario));
const fromCli = (source) => /^cli/i.test(String(source || ""));

/** "<UC>:<point id>[+<core id>]" → {uc, pid, core} */
function memberOf(id, superset) {
  let rest = String(id || "");
  let core = null;
  const k = superset ? rest.lastIndexOf("+") : -1;
  if (k > 0) {
    core = rest.slice(k + 1);
    rest = rest.slice(0, k);
  }
  const i = rest.indexOf(":");
  return { uc: i < 0 ? null : rest.slice(0, i), pid: i < 0 ? rest : rest.slice(i + 1), core };
}

function familyPoints(docs) {
  const ids = new Set();
  for (const d of docs || []) {
    const sup = variantOf(d) === "superset_core";
    const pid = (x) => memberOf(x, sup).pid;
    (d.members || []).forEach((m) => ids.add(pid(m.member_id)));
    (d.assignment || []).forEach((a) => {
      ids.add(pid(a.member_id));
      if (a.own_point_id) ids.add(a.own_point_id);
    });
    ((d.scalable && d.scalable.member_ids) || []).forEach((m) => ids.add(pid(m)));
  }
  return [...ids].filter(Boolean);
}

function Member({ id, names, superset }) {
  const m = memberOf(id, superset);
  return html`<span class="stack gap-0">
    <${PointName} n=${names[m.pid]} id=${m.pid} />
    ${m.uc ? html`<span class="small muted">Best for ${m.uc}${m.core ? " · superset core" : ""}</span>` : null}
  </span>`;
}

// ------------------------------------------------------------------------------------------------ compute
function familyJobTitle(job) {
  const p = job.params || {};
  if (p.name) return `Platform family “${p.name}”`;
  const ucs = Array.isArray(p.ucs) ? p.ucs : [];
  if (!ucs.length) return "Platform family for every use case";
  return ucs.length <= 3 ? `Platform family for ${ucs.join(", ")}` : `Platform family for ${ucs.length} use cases`;
}

/** One progress bar per stage: use cases explored first, then the three views. */
function familyJobView(job) {
  if (!job || !job.active) return job;
  const raw = (job.raw && job.raw.progress) || {};
  if (job.stage === "explore") {
    const item = raw.uc || (job.outer && job.outer.item);
    return { ...job, outer: null, stageLabel: "Use cases explored", message: item ? `Exploring ${item} first` : "Exploring the use cases first" };
  }
  if (job.stage === "family") {
    return { ...job, outer: null, stageLabel: "Views computed", message: "Computing the three views of the family" };
  }
  return job;
}
function ComputeFamily({ scenario, ucs, families, onDone }) {
  const profile = useProfile();
  const [sel, setSel] = useState([]);
  const [name, setName] = useState("");
  const [jobId, setJobId] = useState(null);
  const [startError, setStartError] = useState(null);
  const [starting, setStarting] = useState(false);
  const ready = (ucs || []).filter((u) => !(u.incomplete || []).length);
  const notReady = (ucs || []).filter((u) => (u.incomplete || []).length);
  const { job, error: pollError, cancel, cancelling } = useJob("air", jobId, {
    onDone: (j) => {
      const made = (j.result && j.result.name) || (j.params && j.params.name);
      toast.success(made ? `Platform family “${made}” is ready.` : "The platform family is ready.");
      onDone(made);
    },
  });

  // a family job that is still running in this scope (after a reload or a visit elsewhere) is shown again
  useEffect(() => {
    let alive = true;
    setJobId(null);
    air.get("/api/jobs").then(
      (jobs) => {
        if (!alive || !Array.isArray(jobs)) return;
        const running = jobs.find((j) => j.kind === "family" && ["queued", "running"].includes(j.status) && j.params && j.params.scenario === scenario);
        if (running) setJobId(running.id);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [scenario]);

  useEffect(() => {
    setSel((s) => s.filter((id) => ready.some((u) => u.id === id)));
  }, [ucs]);

  const chosen = sel.length ? ready.filter((u) => sel.includes(u.id)).map((u) => u.id) : ready.map((u) => u.id);
  const defaultName = chosen.join("_");
  const nameError = name && !NAME_RX.test(name) ? "Use letters, digits, “_” and “-” (at most 80 characters)." : null;
  const running = !!job && job.active;

  const start = async () => {
    const finalName = name || defaultName;
    if ((families || []).some((f) => f.name === finalName)) {
      const ok = await confirm({
        title: "Replace the family?",
        message: `A platform family named “${finalName}” exists in this scope. Computing it again replaces it.`,
        confirmLabel: "Replace",
        danger: true,
      });
      if (!ok) return;
    }
    setStartError(null);
    setStarting(true);
    try {
      const j = await air.post("/api/jobs/family", { scenario, ucs: sel.length ? chosen : null, name: name || null });
      setJobId(j.id);
    } catch (err) {
      setStartError(err);
    } finally {
      setStarting(false);
    }
  };

  return html`<${Card}
    title=${html`Compute a platform family<${InfoTip} text=${`The smallest set of explored designs that together serve the chosen use cases, in three views: whole architectures, a shared subsystem with a core per use case, and one superset core per instruction set. Unexplored use cases are explored first (${durationText("family", profile)} with the ${profile} profile).`} />`}
  >
    <div class="stack gap-20">
      <fieldset class="fieldset" disabled=${running}>
        <legend>Use cases</legend>
        <div class="across-uc-grid">
          ${ready.map(
            (u) => html`<${Checkbox}
              key=${u.id}
              checked=${sel.includes(u.id)}
              onChange=${(on) => setSel(on ? [...sel, u.id] : sel.filter((x) => x !== u.id))}
              label=${ucParts(u).id}
              description=${ucParts(u).title || null}
            />`,
          )}
          ${notReady.map(
            (u) => html`<span key=${u.id} data-tip=${`Cannot be explored yet: ${u.incomplete.map((x) => plain(String(x))).join("; ")}`}>
              <${Checkbox} checked=${false} disabled label=${ucParts(u).id} description="Not ready" />
            </span>`,
          )}
        </div>
        <div class="row row-wrap gap-8 mt-8">
          <${Button} size="sm" variant="ghost" disabled=${running || sel.length === ready.length} onClick=${() => setSel(ready.map((u) => u.id))}>Select all</${Button}>
          <${Button} size="sm" variant="ghost" disabled=${running || !sel.length} onClick=${() => setSel([])}>Clear</${Button}>
          <span class="small muted">${sel.length ? `${plural(sel.length, "use case")} selected` : "All use cases"}</span>
        </div>
      </fieldset>
      <${Details} summary="Advanced" open=${!!nameError}>
        <${Field} label="Name" error=${nameError}>
          <${Input} value=${name} onChange=${setName} placeholder=${defaultName} mono disabled=${running} maxlength="80" />
        </${Field}>
      </${Details}>
      <div>
        <${Button}
          variant="primary"
          icon="play"
          loading=${starting}
          disabled=${running || !!nameError || !chosen.length}
          onClick=${start}
        >Compute family</${Button}>
      </div>
      ${startError ? html`<${ErrorPanel} title="The family could not be started" error=${startError} onRetry=${start} />` : null}
      ${pollError && !job ? html`<${ErrorPanel} title="The progress could not be read" error=${pollError} />` : null}
      ${job
        ? html`<div class="stack gap-8">
            <${JobProgress} job=${familyJobView(job)} title=${familyJobTitle(job)} onCancel=${cancel} cancelling=${cancelling} />
            ${job.terminal && job.status !== "done"
              ? html`<div><${Button} size="sm" variant="ghost" onClick=${() => setJobId(null)}>Dismiss</${Button}></div>`
              : null}
          </div>`
        : null}
    </div>
  </${Card}>`;
}

// ------------------------------------------------------------------------------------------------ list
function FamilyList({ scenario, rev, base, ucs, list, reloadList }) {
  const families = list.data || [];
  const [details, setDetails] = useState({});
  useEffect(() => {
    let alive = true;
    const shown = families.slice(0, 12);
    Promise.all(
      shown.map((f) =>
        loadFamily(scenario, f.name).then(
          (d) => [f.name, d],
          () => [f.name, null],
        ),
      ),
    ).then((pairs) => alive && setDetails(Object.fromEntries(pairs)));
    return () => {
      alive = false;
    };
  }, [scenario, rev, families.map((f) => f.name).join("|")]);

  const open = (f) => navigate(`${base}/families/${enc(f.name)}`);
  const whole = (f) => {
    const d = details[f.name];
    return d && d.documents ? d.documents.find((x) => variantOf(x) === "whole") || d.documents[0] : null;
  };
  const columns = [
    {
      key: "name",
      label: "Family",
      sortable: true,
      render: (f) => html`<span class="row gap-8"><a href=${`#${base}/families/${enc(f.name)}`} class="mono">${f.name}</a>${fromCli(f.source)
        ? html`<${Badge} size="sm" variant="outline" title="Computed with the exploration engine's command line">Command line</${Badge}>`
        : null}</span>`,
    },
    { key: "ucs", label: "Use cases", render: (f) => (whole(f) ? html`<${UcIds} ids=${whole(f).ucs} ucs=${ucs} />` : null) },
    {
      key: "designs",
      label: "Designs",
      align: "right",
      title: "Designs in the family, against one design per use case",
      render: (f) => (whole(f) ? html`<span>${whole(f).designs_together}</span><span class="muted"> of ${whole(f).designs_separately}</span>` : null),
    },
    { key: "area", label: "Area built", align: "right", title: "Total area of the designs built (whole architectures)", render: (f) => (whole(f) ? mm2(whole(f).area_together_mm2) : null) },
    {
      key: "covered",
      label: "Covered",
      align: "right",
      render: (f) => (whole(f) ? `${(whole(f).coverable || []).length} of ${(whole(f).ucs || []).length}` : null),
    },
    { key: "open", label: "", className: "col-actions", render: (f) => html`<${Button} size="sm" variant="ghost" iconRight="chevron-right" href=${`#${base}/families/${enc(f.name)}`} ariaLabel=${`Open ${f.name}`}>Open</${Button}>` },
  ];
  return html`<${Section}
    title="Families"
    actions=${html`<${IconButton} size="sm" icon="refresh-cw" disabled=${list.loading} onClick=${reloadList} label="Refresh" />`}
  >
    ${list.error && !list.data
      ? html`<${ErrorPanel} title="The families could not be loaded" error=${list.error} onRetry=${reloadList} />`
      : !list.data
        ? html`<${Loading} label="Loading the families…" />`
        : !families.length
          ? html`<${EmptyState} compact icon="blocks" title="No family yet" />`
          : html`<${Table} columns=${columns} rows=${families} rowKey="name" onRowClick=${open} ariaLabel="Platform families" />`}
  </${Section}>`;
}

// ------------------------------------------------------------------------------------------------ detail
/** The engine's table texts use the abbreviation "UC"; the product says "use case". */
const ucWords = (s) =>
  String(plain(s) || "")
    .replace(/\bUCs\b/g, "use cases")
    .replace(/\bUC\b/g, "use case")
    .replace(/^use case/, "Use case");

function CostTable({ table }) {
  if (!table || !(table.rows || []).length) return null;
  const variants = table.variants || [];
  const columns = [
    { key: "label", label: "Measure", render: (r) => ucWords(r[0]) },
    ...table.columns.map((c, i) => ({
      key: `c${i}`,
      label: (VIEWS[variants[i]] || {}).label || ucWords(c),
      align: "right",
      render: (r) => (r[1] || [])[i] ?? null,
    })),
  ];
  return html`<${Card} title=${html`Cost side by side<${InfoTip} text=${ucWords(table.note) || "Designs and areas, counted alike in every view."} />`} padded=${false}>
    <${Table} columns=${columns} rows=${table.rows} rowKey=${(r, i) => i} ariaLabel="Cost of the three views" />
  </${Card}>`;
}

function AreaChart({ doc, names, superset, ucs }) {
  const rows = doc.assignment || [];
  const option = useMemo(() => {
    const ordered = [...rows].reverse();
    return {
      grid: { left: 8, right: 24 },
      xAxis: { type: "value", name: "Area (mm²)", valueFormatter: (v) => `${fmtNum(v)} mm²` },
      yAxis: { type: "category", data: ordered.map((a) => a.uc_ref) },
      series: [
        { type: "bar", name: "As built in the family", data: ordered.map((a) => a.member_area_mm2) },
        { type: "bar", name: "Own best design", data: ordered.map((a) => a.own_area_mm2) },
      ],
    };
  }, [rows]);
  const table = {
    columns: [
      { key: "uc", label: "Use case", render: (a) => html`<${UcName} uc=${a.uc_ref} ucs=${ucs} inline />` },
      { key: "member", label: "Built as", render: (a) => html`<${Member} id=${a.member_id} names=${names} superset=${superset} />` },
      { key: "built", label: "As built (mm²)", align: "right", render: (a) => fmtNum(a.member_area_mm2) },
      { key: "own", label: "Own best design (mm²)", align: "right", render: (a) => fmtNum(a.own_area_mm2) },
      { key: "diff", label: "Difference", align: "right", render: (a) => signedMm2(a.member_area_mm2 - a.own_area_mm2) },
    ],
    rows,
    rowKey: "uc_ref",
  };
  if (!rows.length) return null;
  return html`<${Card} title=${html`Area per use case<${InfoTip} text="The design each use case gets in the family, against its own best design." />`}>
    <${Chart} option=${option} table=${table} height=${Math.max(180, 64 + rows.length * 44)} ariaLabel="Area per use case: as built in the family and the use case's own best design" />
  </${Card}>`;
}

function SupersetPanel({ superset, ucs }) {
  const perUc = superset.per_uc || [];
  const [cols, setCols] = useShownColumns("family-superset", ["status", "fit", "area", "power", "load"]);
  const both = (own, sup, fmt) => (own === null || own === undefined || own === sup ? fmt(sup) : html`<span class="muted">${fmt(own)} →</span> ${fmt(sup)}`);
  const perColumns = [
    { key: "uc", label: "Use case", render: (r) => html`<${UcName} uc=${r.uc_ref} ucs=${ucs} inline />` },
    { key: "status", label: "Status", render: (r) => html`<${StatusMark} status=${r.status} />` },
    { key: "fit", label: "Fit", align: "right", title: "With its own core → with the superset core", render: (r) => both(r.core_per_uc && r.core_per_uc.fit_score, r.fit_score, fmtScore) },
    { key: "area", label: "Area (mm²)", align: "right", render: (r) => both(r.core_per_uc && r.core_per_uc.area_mm2, r.area_mm2, fmtNum) },
    { key: "power", label: "Power (mW)", align: "right", render: (r) => both(r.core_per_uc && r.core_per_uc.power_mw, r.power_mw, fmtNum) },
    { key: "load", label: "Host load", align: "right", render: (r) => both(r.core_per_uc && r.core_per_uc.host_load, r.host_load, (v) => fmtPct(v)) },
    {
      key: "unneeded",
      label: "ISA items it does not need",
      render: (r) => {
        const list = r.extensions_not_needed || [];
        if (!list.length) return html`<span class="muted">None</span>`;
        return html`<span data-tip=${list.join(", ")}>${list.length}: <span class="mono small">${list.slice(0, 4).join(", ")}${list.length > 4 ? " …" : ""}</span></span>`;
      },
    },
    { key: "side", label: "Side effects", render: (r) => ((r.side_effects || []).length ? r.side_effects.map((x) => plain(x)).join("; ") : null) },
  ];
  return html`<div class="stack gap-16">
    ${(superset.cores || []).map((core) => {
      const isaRows = (core.isa || []).map((item) => ({ item, by: (core.required_by || {})[item] || [] }));
      const all = (core.ucs || []).length;
      return html`<${Card}
        key=${core.core_id}
        title=${`${core.word_size ? `RV${core.word_size} ` : ""}superset core`}
        subtitle=${`On the ${core.host_ref} host · ${(core.roles || []).map((r) => r.replace(/_/g, " ")).join(", ")} · ${plural((core.isa || []).length, "ISA item")}`}
        actions=${html`<${UcIds} ids=${core.ucs} ucs=${ucs} />`}
      >
        <div class="stack gap-12">
          <${Table}
            dense
            stickyHeader
            maxHeight=${300}
            columns=${[
              { key: "item", label: "ISA item", mono: true, render: (r) => r.item },
              {
                key: "by",
                label: "Required by",
                render: (r) => (r.by.length === all && all > 1 ? html`<span class="muted">Every use case of this core</span>` : html`<${UcIds} ids=${r.by} ucs=${ucs} />`),
              },
            ]}
            rows=${isaRows}
            rowKey="item"
            ariaLabel="Instruction set of the superset core"
          />
          ${core.basis
            ? html`<${Details} summary="Why each use case needs it">
                <ul class="across-notes">${Object.entries(core.basis).map(
                  ([uc, b]) => html`<li key=${uc} data-tip=${plain(String(b))}><b>${uc}</b>: ${plain(String(b)).replace(/\s*\((?:document|assumption|estimate|partner)\b[^)]*\)/gi, "")}</li>`,
                )}</ul>
              </${Details}>`
            : null}
        </div>
      </${Card}>`;
    })}
    <${Card}
      title=${html`Each use case on the superset core<${InfoTip} text="With its own core → with the superset core." />`}
      actions=${html`<${ColumnsMenu} columns=${perColumns} shown=${cols} onChange=${setCols} fixed=${["uc"]} />`}
      padded=${false}
    >
      <${Table} columns=${visibleColumns(perColumns, cols, ["uc"])} rows=${perUc} rowKey="uc_ref" ariaLabel="Use cases on the superset core" />
    </${Card}>
    <div>
      ${superset.single_core ? html`<${Details} summary="One core for all the use cases"><${Plain} tag="p" class="across-text" t=${superset.single_core.text} /></${Details}>` : null}
      ${superset.host_rule ? html`<${Details} summary="How the superset core is chosen"><p class="across-text">${plain(superset.host_rule)}</p></${Details}>` : null}
    </div>
  </div>`;
}

function ViewDetail({ doc, names, ucs, base, scenario }) {
  const [assignCols, setAssignCols] = useShownColumns("family-assignment", ["member", "fit", "built", "power", "own"]);
  const variant = variantOf(doc);
  const superset = variant === "superset_core";
  const cost = doc.cost || null;
  const built = variant === "whole" || !cost ? doc.designs_together : (cost.built_designs || []).length;
  const memberColumns = [
    { key: "member", label: "Member", render: (m) => html`<${Member} id=${m.member_id} names=${names} superset=${superset} />` },
    { key: "area", label: "Area (mm²)", align: "right", sortable: true, sortValue: (m) => m.area_mm2, render: (m) => fmtNum(m.area_mm2) },
    { key: "serves", label: "Serves", render: (m) => html`<${UcIds} ids=${m.serves} ucs=${ucs} />` },
    { key: "fits", label: "Fits", title: "Every use case this design fits, served or not", render: (m) => html`<${UcIds} ids=${m.fits} ucs=${ucs} />` },
  ];
  const nominal = variant !== "whole" ? ", core at nominal" : "";
  const assignColumns = [
    { key: "uc", label: "Use case", render: (a) => html`<${UcName} uc=${a.uc_ref} ucs=${ucs} inline />` },
    { key: "member", label: "Served by", render: (a) => html`<${Member} id=${a.member_id} names=${names} superset=${superset} />` },
    { key: "fit", label: "Fit", align: "right", sortable: true, sortValue: (a) => a.fit_score, render: (a) => fmtScore(a.fit_score) },
    { key: "built", label: "Area as built (mm²)", align: "right", render: (a) => fmtNum(a.member_area_mm2) },
    {
      key: "power",
      label: "Power (mW)",
      title: nominal ? "With each use case's core at its nominal operating point: not comparable with the whole-architecture view" : undefined,
      align: "right",
      render: (a) => (isNum(a.power_mw) ? fmtNum(a.power_mw) : null),
    },
    { key: "load", label: nominal ? "Host load (core at nominal)" : "Host load", align: "right", render: (a) => (isNum(a.host_load) ? fmtPct(a.host_load) : null) },
    {
      key: "own",
      label: "Own best design",
      render: (a) => (a.own_point_id ? html`<a href=${href(`/library/explorations/${enc(a.uc_ref)}/recommendation`)} class="across-plain-link"><${PointName} n=${names[a.own_point_id]} id=${a.own_point_id} /></a>` : null),
    },
    { key: "ownArea", label: "Own area (mm²)", align: "right", render: (a) => fmtNum(a.own_area_mm2) },
  ];
  return html`<div class="stack gap-16">
    <div class="stat-grid">
      <${Stat} label="Use cases covered" value=${`${(doc.coverable || []).length} of ${(doc.ucs || []).length}`} icon="target" />
      <${Stat}
        label="Designs built"
        value=${built}
        icon="cpu"
        title=${variant === "whole" || !cost
          ? `Instead of ${doc.designs_separately} separate designs`
          : `${plural(cost.platform_designs, "shared subsystem")} and ${plural((cost.core_designs || []).length, "core design")}; ${doc.designs_separately} separately`}
      />
      <${Stat} label="Area built" value=${fmtNum(doc.area_together_mm2)} unit="mm²" title=${`Against ${mm2(doc.area_separately_mm2)} for separate designs`} />
      <${Stat} label="Area overhead" value=${signedMm2(doc.area_overhead_mm2).replace(" mm²", "")} unit="mm²" title="Area as built minus each use case's own best design, summed" />
    </div>
    ${(doc.uncoverable || []).length
      ? html`<${Callout} kind="warning" title=${`${plural(doc.uncoverable.length, "use case")} cannot be covered`} />`
      : null}
    ${superset && doc.superset ? html`<${SupersetPanel} superset=${doc.superset} ucs=${ucs} />` : null}
    <${AreaChart} doc=${doc} names=${names} superset=${superset} ucs=${ucs} />
    <${Card} title="Members" padded=${false}>
      <${Table} columns=${memberColumns} rows=${doc.members || []} rowKey="member_id" ariaLabel="Members of the family" />
    </${Card}>
    <${Card}
      title=${html`Assignment<${InfoTip} text=${nominal ? "Which member serves each use case. Power and host load use each use case's core at its nominal operating point." : "Which member serves each use case."} />`}
      actions=${html`<${ColumnsMenu} columns=${assignColumns} shown=${assignCols} onChange=${setAssignCols} fixed=${["uc"]} />`}
      padded=${false}
    >
      <${Table} columns=${visibleColumns(assignColumns, assignCols, ["uc"])} rows=${doc.assignment || []} rowKey="uc_ref" ariaLabel="Assignment of use cases to members" />
    </${Card}>
    ${(doc.uncoverable || []).length
      ? html`<${Details} summary="Why some use cases cannot be covered">
          <ul class="across-list">${doc.uncoverable.map((u) => html`<li key=${u.uc_ref}><b>${u.uc_ref}</b>: <${Plain} t=${u.reason} /></li>`)}</ul>
        </${Details}>`
      : null}
    <div class="row row-wrap gap-12 across-view-foot">
      ${doc.scalable
        ? html`<span class="small"><b>Scalable structure:</b> ${(doc.scalable.member_ids || []).map((x, k) => html`${k ? ", " : ""}<${PointName} inline n=${names[memberOf(x, superset).pid]} id=${memberOf(x, superset).pid} />`)} covers ${(doc.scalable.covers || []).join(", ")} (${mm2(doc.scalable.area_mm2)})</span>`
        : null}
    </div>
    ${isNum(doc.n_candidates) || doc.trust
      ? html`<${Details} summary="How it was computed">
          <div class="stack gap-8">
            ${isNum(doc.n_candidates)
              ? html`<span class="small muted">${plural(doc.n_candidates, superset ? "design" : "candidate")} evaluated${isNum(doc.best_feasible) && isNum(doc.front_cap)
                  ? ` · per use case: its ${doc.best_feasible} best feasible designs and the ${doc.front_cap} best of its trade-off front`
                  : ""}</span>`
              : null}
            ${doc.trust ? html`<div><${TrustChip} trust=${doc.trust} /></div>` : null}
          </div>
        </${Details}>`
      : null}
  </div>`;
}

function FamilyDetail({ name, scenario, rev, base, query, ucs }) {
  const fam = useShared(familyKey(scenario, rev, name), () => loadFamily(scenario, name), { group: `family|${scenario}|${name}` });
  const [names, setNames] = useState({});
  const [showReport, setShowReport] = useState(false);
  const data = fam.data;
  const docs = (data && data.documents) || [];
  useEffect(() => {
    if (!docs.length) return undefined;
    let alive = true;
    fetchNames(familyPoints(docs), scenario).then((n) => alive && setNames(n));
    return () => {
      alive = false;
    };
  }, [data, scenario]);
  const reportHtml = useMemo(() => (showReport && data && data.report ? markdownToHtml(data.report) : ""), [showReport, data]);

  const back = html`<${Button} size="sm" variant="ghost" icon="arrow-left" href=${`#${base}/families`}>All families</${Button}>`;
  if (!data && fam.error) {
    return html`<div class="stack gap-16">
      <div>${back}</div>
      ${fam.error.status === 404
        ? html`<${EmptyState} icon="blocks" title="Family not found" action=${html`<${Button} href=${`#${base}/families`}>Show families</${Button}>`} />`
        : html`<${ErrorPanel} title="The family could not be loaded" error=${fam.error} onRetry=${() => fam.reload()} />`}
    </div>`;
  }
  if (!data) return html`<div class="stack gap-16"><div>${back}</div><${Loading} label="Loading the family…" /></div>`;

  const variants = docs.map(variantOf);
  const view = variants.includes(query.get("view")) ? query.get("view") : variants[0];
  const doc = docs[variants.indexOf(view)];
  const ucList = (docs[0] && docs[0].ucs) || [];
  return html`<div class="stack gap-24">
    <div class="stack gap-12">
      <div>${back}</div>
      <div class="across-family-head">
        <div class="stack gap-4">
          <h2 class="across-family-title">Platform family <span class="mono">${data.name}</span></h2>
          <div class="row row-wrap gap-8 small muted">
            <span>For</span><${UcIds} ids=${ucList} ucs=${ucs} />
            ${fromCli(data.source) ? html`<${Badge} size="sm" variant="outline">Command line</${Badge}>` : null}
          </div>
        </div>
        <${Button}
          icon="download"
          disabled=${!data.report}
          onClick=${() => downloadBlob(data.report, `family_${data.name}.md`, "text/markdown")}
        >Download report</${Button}>
      </div>
    </div>
    <${CostTable} table=${data.cost_table} />
    ${docs.length
      ? html`<div class="stack gap-16">
          <div class="row row-wrap gap-8">
            <${Tabs}
              variant="pill"
              ariaLabel="Views of the family"
              tabs=${docs.map((d) => ({ id: variantOf(d), label: (VIEWS[variantOf(d)] || { label: variantOf(d) }).label }))}
              value=${view}
              onChange=${(v) => setQuery({ view: v })}
            />
            ${VIEWS[view] ? html`<${InfoTip} text=${VIEWS[view].desc} />` : null}
          </div>
          <${ViewDetail} key=${view} doc=${doc} names=${names} ucs=${ucs} base=${base} scenario=${scenario} />
        </div>`
      : html`<${EmptyState} icon="blocks" title="This family has no views" />`}
    ${data.report
      ? html`<div class="across-report-details" onToggleCapture=${(e) => e.target.tagName === "DETAILS" && setShowReport(e.target.open)}>
          <${Details} summary="Engine report">
            ${showReport ? html`<${SafeHtml} html=${reportHtml} class="across-report" />` : null}
          </${Details}>
        </div>`
      : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ page part
export function Families({ scenario, rev, base, sub, query, ucs }) {
  // the page remounts on every address change, so a reload must clear the shared entries, not only local state
  const list = useShared(`families|${scenario}|${rev}`, () => air.get(withScenario("/api/families", scenario)), {
    group: `families|${scenario}`,
  });
  const reloadList = () => {
    invalidateShared(`family|${scenario}|`);
    list.reload();
  };
  if (sub) return html`<${FamilyDetail} key=${sub} name=${sub} scenario=${scenario} rev=${rev} base=${base} query=${query} ucs=${ucs} />`;
  return html`<div class="stack gap-32">
    <${ComputeFamily}
      scenario=${scenario}
      ucs=${ucs}
      families=${list.data}
      onDone=${(made) => {
        reloadList();
        if (made) navigate(`${base}/families/${enc(made)}`);
      }}
    />
    <${FamilyList} scenario=${scenario} rev=${rev} base=${base} ucs=${ucs} list=${list} reloadList=${reloadList} />
  </div>`;
}

