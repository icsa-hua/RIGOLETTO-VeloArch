// Library › Hardware (#/library/hardware): the preset hardware targets and your own architectures (create, edit,
// duplicate, delete). The roofline model uses peak compute, memory bandwidth and energy per FLOP and per byte.
import { html, useState } from "../lib/preact.js";
import { errorMessage, velo } from "../lib/api.js";
import { DASH, fmtByteRate, fmtFlopRate, fmtFreq, fmtInt, fmtIntensity, fmtNum, fmtPower } from "../lib/format.js";
import { useStudy } from "../lib/study.js";
import { Badge, Button, Card, ColumnsMenu, EmptyState, ErrorPanel, IconButton, InfoTip, Loading, Menu, PageHeader, Table, Tooltip, confirm, toast, visibleColumns } from "../lib/components.js";
import { ArchitectureDialog, powerAtPeak, useArchitectures } from "./velo/arch.js";
import { rooflineHref } from "./velo/common.js";

const pj = (j) => (j === null || j === undefined ? DASH : `${fmtNum(j * 1e12)} pJ`);

function columns({ custom, onEdit, onDuplicate, onDelete }) {
  return [
    {
      key: "name",
      label: "Name",
      sortable: true,
      className: "cell-strong",
      render: (a) =>
        a.notes || a.description
          ? html`<${Tooltip} text=${a.notes || a.description}><span class="has-tip">${a.name}</span></${Tooltip}>`
          : a.name,
    },
    { key: "parallel_units", label: "MAC units", align: "right", sortable: true, title: "Multiply-accumulate units (each does 2 FLOPs per cycle)", render: (a) => fmtInt(a.parallel_units) },
    { key: "frequency", label: "Clock", align: "right", sortable: true, render: (a) => fmtFreq(a.frequency) },
    { key: "peak_compute", label: "Peak compute", align: "right", sortable: true, sortFirst: "desc", render: (a) => fmtFlopRate(a.peak_compute) },
    { key: "memory_bandwidth", label: "Bandwidth", align: "right", sortable: true, sortFirst: "desc", render: (a) => fmtByteRate(a.memory_bandwidth) },
    { key: "ridge_point", label: "Ridge point", align: "right", sortable: true, title: "Arithmetic intensity at which the target stops being memory-bound", render: (a) => fmtIntensity(a.ridge_point) },
    { key: "energy_per_op", label: "Energy / FLOP", align: "right", sortable: true, render: (a) => pj(a.energy_per_op) },
    { key: "energy_per_byte", label: "Energy / byte", align: "right", sortable: true, render: (a) => pj(a.energy_per_byte) },
    { key: "power", label: "Power at peak", align: "right", sortable: true, sortValue: powerAtPeak, title: "Compute at its peak plus memory at full bandwidth", render: (a) => fmtPower(powerAtPeak(a)) },
    custom
      ? null
      : { key: "source", label: "Values", render: (a) => html`<${Badge} size="sm" variant="outline">${a.source === "public specifications" ? "Public specifications" : "Illustrative"}</${Badge}>` },
    {
      key: "actions",
      label: "",
      className: "col-actions",
      render: (a) =>
        custom
          ? html`<${Menu}
              label=${`Actions for ${a.name}`}
              items=${[
                { label: "Edit…", icon: "pencil", onClick: () => onEdit(a) },
                { label: "Duplicate…", icon: "copy", onClick: () => onDuplicate(a) },
                { label: "Compare on the roofline", icon: "chart-spline", href: rooflineHref({ hw: [a.id] }) },
                { divider: true },
                { label: "Delete…", icon: "trash-2", danger: true, onClick: () => onDelete(a) },
              ]}
            />`
          : html`<${IconButton} size="sm" icon="copy" label=${`Duplicate ${a.name} as your own architecture`} onClick=${() => onDuplicate(a)} />`,
    },
  ].filter(Boolean);
}

// six columns by default (spec §10.7); MAC units, clock and the energy values are behind "Columns"
const DEFAULT_COLUMNS = ["peak_compute", "memory_bandwidth", "ridge_point", "power", "source"];
const FIXED = ["name"];

export default function HardwarePage() {
  const archs = useArchitectures();
  const [shown, setShown] = useState(DEFAULT_COLUMNS);
  const { reloadList } = useStudy();
  const [dialog, setDialog] = useState(null);
  const data = archs.data;

  const remove = async (a) => {
    const ok = await confirm({
      title: `Delete ${a.name}?`,
      message: "Studies that compare their model on it no longer show it. This cannot be undone.",
      confirmLabel: "Delete architecture",
      danger: true,
    });
    if (!ok) return;
    try {
      await velo.del(`/api/architectures/${encodeURIComponent(a.id)}`);
      toast.success(`${a.name} deleted.`);
      archs.reload();
      reloadList();
    } catch (err) {
      toast(errorMessage(err), { kind: "error", title: "The architecture was not deleted" });
    }
  };
  const handlers = {
    onEdit: (a) => setDialog({ mode: "edit", initial: a }),
    onDuplicate: (a) => setDialog({ mode: "duplicate", initial: a }),
    onDelete: remove,
  };

  const presetCols = columns({ custom: false, ...handlers });
  const customCols = columns({ custom: true, ...handlers });

  let body;
  if (archs.error) body = html`<${ErrorPanel} title="The hardware could not be loaded" error=${archs.error} onRetry=${archs.reload} />`;
  else if (!data) body = html`<${Loading} label="Loading the hardware…" />`;
  else {
    body = html`<div class="stack gap-16">
      <${Card}
        title=${html`Presets<${InfoTip} text="Generic targets shipped with VeloArch; duplicate one to change its values. Peak compute = 2 × MAC units × clock; ridge point = peak compute ÷ memory bandwidth." />`}
        actions=${html`<${ColumnsMenu} columns=${presetCols} shown=${shown} onChange=${setShown} fixed=${FIXED} />`}
        padded=${false}
      >
        <${Table} columns=${visibleColumns(presetCols, shown, FIXED)} rows=${data.presets || []} dense ariaLabel="Preset hardware" />
      </${Card}>
      <${Card}
        title=${html`Your architectures<${InfoTip} text="Targets you describe yourself: available to every study." />`}
        padded=${false}
        actions=${(data.custom || []).length ? html`<${ColumnsMenu} columns=${customCols} shown=${shown} onChange=${setShown} fixed=${FIXED} />` : null}
      >
        ${(data.custom || []).length
          ? html`<${Table} columns=${visibleColumns(customCols, shown, FIXED)} rows=${data.custom} dense ariaLabel="Your architectures" />`
          : html`<${EmptyState}
              compact
              bare
              icon="cpu"
              title="None of your own yet"
            />`}
      </${Card}>
    </div>`;
  }

  return html`<${PageHeader}
      title="Hardware"
      description="Targets for the roofline model"
      actions=${html`<${Button} variant="primary" icon="plus" onClick=${() => setDialog({ mode: "new" })}>New architecture</${Button}>`}
    />
    ${body}
    <${ArchitectureDialog}
      open=${!!dialog}
      mode=${dialog ? dialog.mode : "new"}
      initial=${dialog ? dialog.initial : null}
      onClose=${() => setDialog(null)}
      onSaved=${() => {
        setDialog(null);
        archs.reload();
      }}
    />`;
}
