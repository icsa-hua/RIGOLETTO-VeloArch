// Study step 2 — Hardware (#/study/:id/hardware): choose hardware targets (presets + custom, "New architecture"
// inline), one chart (roofline or a metric per target) and a compact results table (6 columns; the rest behind
// "Columns"; both latencies explained in an InfoTip; export in a small menu). The choice is saved on the study
// (PATCH architecture_ids), which also marks the step done.
import { html, useEffect, useRef, useState } from "../../lib/preact.js";
import { errorMessage } from "../../lib/api.js";
import { StepFooter, stepHref, useStudy } from "../../lib/study.js";
import { Button, Card, EmptyState, ErrorPanel, InfoTip, Loading, PageHeader, Spinner } from "../../lib/components.js";
import { ArchitectureDialog, allArchitectures, useArchitectures } from "../velo/arch.js";
import { ExportButtons, HardwareChartCard, HardwarePicker, ResultsCard, useEvaluate } from "../velo/roofline_view.js";

const SAVE_DELAY_MS = 500;

export default function StudyHardwarePage() {
  const { study, update } = useStudy();
  const archs = useArchitectures();
  const [selected, setSelected] = useState(() => study.architecture_ids || []);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [dialog, setDialog] = useState(false);
  const timer = useRef(0);
  const hasModel = !!study.model_id && !study.model_missing;

  useEffect(() => {
    setSelected(study.architecture_ids || []);
  }, [study.id]);

  const known = new Set(allArchitectures(archs.data).map((a) => a.id));
  const chosen = archs.data ? selected.filter((id) => known.has(id)) : selected;
  const evaluation = useEvaluate(hasModel ? [study.model_id] : [], chosen);

  const save = async (ids) => {
    setSaving(true);
    setSaveError(null);
    try {
      await update({ architecture_ids: ids });
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  // visiting the step with results on screen confirms the choice (the step is then done)
  useEffect(() => {
    if (evaluation.data && !study.hardware_confirmed && chosen.length) save(chosen);
  }, [!!evaluation.data]);

  const change = (ids) => {
    setSelected(ids);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => save(ids), SAVE_DELAY_MS);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const added = (arch) => {
    setDialog(false);
    archs.reload();
    change([...chosen, arch.id]);
  };

  const data = evaluation.data;
  const header = html`<${PageHeader}
    title="Hardware"
    actions=${data ? html`<${ExportButtons} data=${data} name=${`${study.name} hardware`.replace(/[^\w.-]+/g, "_")} />` : null}
  />`;

  if (!hasModel) {
    return html`${header}
      <${EmptyState}
        icon="boxes"
        title="Choose the model first"
        action=${html`<${Button} variant="primary" href=${stepHref(study.id, "model")} icon="arrow-left">Choose model</${Button}>`}
      />
      <${StepFooter} study=${study} step="hardware" />`;
  }

  const savedNote = saving
    ? html`<span class="status status-muted"><${Spinner} size=${13} />Saving…</span>`
    : saveError
      ? html`<span class="status status-error" title=${errorMessage(saveError)}>Not saved</span>`
      : null;

  return html`${header}
    <div class="stack gap-16">
      <${Card}
        title=${html`Targets<${InfoTip} text="Choose the hardware to compare. The choice is kept with the study and used in its report." />`}
        actions=${html`${savedNote}<${Button} size="sm" variant="ghost" icon="plus" onClick=${() => setDialog(true)}>New architecture</${Button}>`}
      >
        ${archs.error
          ? html`<${ErrorPanel} title="The hardware could not be loaded" error=${archs.error} onRetry=${archs.reload} />`
          : !archs.data
            ? html`<${Loading} label="Loading the hardware…" />`
            : html`<${HardwarePicker} archs=${archs.data} selected=${chosen} onChange=${change} />`}
      </${Card}>
      ${evaluation.error
        ? html`<${ErrorPanel} title="The comparison could not be computed" error=${evaluation.error} onRetry=${evaluation.reload} />`
        : !data
          ? html`<${Loading} label="Computing the roofline…" />`
          : html`<${Loading} loading=${evaluation.loading} label="Updating…">
              <div class="stack gap-16">
                <${ResultsCard} data=${data} />
                <${HardwareChartCard} data=${data} />
              </div>
            </${Loading}>`}
    </div>
    <${ArchitectureDialog} open=${dialog} mode="new" onClose=${() => setDialog(false)} onSaved=${added} />
    <${StepFooter} study=${study} step="hardware" />`;
}
