/**
 * Shared helpers of the VeloArch pages (study steps 1–2, library Models / Hardware / Roofline, home).
 *
 * Exports
 *   TASKS, taskLabel(task)          task types of the API and their words
 *   SHAPE_PRESETS                   quick input shapes (text "1,3,224,224")
 *   modelHref(id), rooflineHref({models, hw})
 *   ModelStatus{model}              "Complete" / "Partial" (warning) with the reason in a tooltip
 *   modelSubtitle(model)            "Classification · 1×3×224×224 · 3.63 GFLOP"
 *   PENDING_PREFIX, pendingAnalysis.{get(studyId), set(studyId, {job, name}), clear(studyId)}
 *                                   an analysis started for a study whose model is not known yet (the study is
 *                                   linked to the model when the job finishes; survives reloads)
 */
import { html } from "../../lib/preact.js";
import { fmtFlops, fmtShape } from "../../lib/format.js";
import { storage } from "../../lib/store.js";
import { Icon, Tooltip } from "../../lib/components.js";

export const TASKS = [
  { value: "classification", label: "Classification" },
  { value: "segmentation", label: "Segmentation" },
  { value: "object_detection", label: "Object detection" },
  { value: "other", label: "Other" },
];

export const taskLabel = (task) => (TASKS.find((t) => t.value === task) || { label: task ? String(task).replace(/_/g, " ") : "Other" }).label;

export const SHAPE_PRESETS = [
  { value: "1,3,224,224", label: "1×3×224×224" },
  { value: "1,3,256,256", label: "1×3×256×256" },
  { value: "1,3,320,320", label: "1×3×320×320" },
  { value: "1,3,640,640", label: "1×3×640×640" },
];

export const DEFAULT_SHAPE = { classification: "1,3,224,224", segmentation: "1,3,256,256", object_detection: "1,3,320,320", other: "1,3,224,224" };

const enc = encodeURIComponent;
export const modelHref = (id) => `#/library/models/${enc(id)}`;
export function rooflineHref({ models = [], hw = [] } = {}) {
  const q = [];
  if (models.length) q.push(`models=${models.map(enc).join(",")}`);
  if (hw.length) q.push(`hw=${hw.map(enc).join(",")}`);
  return `#/library/roofline${q.length ? `?${q.join("&")}` : ""}`;
}

export function partialReason(model) {
  if (!model) return null;
  if (model.forward_ok === false) return "The forward pass failed: the totals cover the layers that ran before the failure.";
  if (model.partial_analysis) return "No operations were counted: the totals are incomplete.";
  return null;
}

export function ModelStatus({ model }) {
  if (!model) return null;
  if (model.kind === "manual") {
    return html`<${Tooltip} text="Totals entered by hand: no layers."><span class="status status-muted"><${Icon} name="pencil" size=${14} />By hand</span></${Tooltip}>`;
  }
  const reason = partialReason(model);
  if (reason) {
    return html`<${Tooltip} text=${reason}><span class="status status-warning"><${Icon} name="triangle-alert" size=${14} />Partial</span></${Tooltip}>`;
  }
  return html`<span class="status"><${Icon} name="circle-check" size=${14} />Complete</span>`;
}

export function modelSubtitle(model) {
  if (!model) return "";
  return [taskLabel(model.task_type), model.input_shape ? fmtShape(model.input_shape) : model.kind === "manual" ? "entered by hand" : null, model.operations ? fmtFlops(model.operations) : null]
    .filter(Boolean)
    .join(" · ");
}

export const PENDING_PREFIX = "veloarch.pending.";
export const pendingAnalysis = {
  get(studyId) {
    const raw = storage.get(PENDING_PREFIX + studyId, null);
    if (!raw) return null;
    try {
      const v = JSON.parse(raw);
      return v && v.job ? v : null;
    } catch {
      return null;
    }
  },
  set(studyId, value) {
    storage.set(PENDING_PREFIX + studyId, JSON.stringify(value));
  },
  clear(studyId) {
    storage.remove(PENDING_PREFIX + studyId);
  },
};
