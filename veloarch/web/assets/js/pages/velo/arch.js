/**
 * Hardware architectures: the "New architecture" dialog (unit-aware inputs, live derived values) and helpers.
 * Used by the library Hardware page and study step 2.
 *
 * Exports
 *   useArchitectures()      → useApi("/api/architectures") ({presets, custom})
 *   allArchitectures(data)  → [...presets, ...custom]
 *   archSummary(arch)       "4.37 TFLOP/s · 192 GB/s"
 *   powerAtPeak(arch)       W at peak compute with the memory at full bandwidth
 *   ArchitectureDialog{open, mode: "new"|"edit"|"duplicate", initial (arch), onClose, onSaved(arch)}
 *     the API takes SI units (Hz, B/s, J); the form shows MHz/GHz, GB/s and pJ
 */
import { html, useEffect, useState } from "../../lib/preact.js";
import { errorMessage, useApi, velo } from "../../lib/api.js";
import { DASH, fmtByteRate, fmtFlopRate, fmtIntensity, fmtPower, isNum } from "../../lib/format.js";
import { Button, Callout, Dialog, Field, Input, NumberInput, Segmented, Textarea, toast } from "../../lib/components.js";

export const useArchitectures = () => useApi("/api/architectures");

export const allArchitectures = (data) => (data ? [...(data.presets || []), ...(data.custom || [])] : []);

export const archSummary = (a) => (a ? `${fmtFlopRate(a.peak_compute)} · ${fmtByteRate(a.memory_bandwidth)}` : "");

export function powerAtPeak(a) {
  if (!a || !isNum(a.peak_compute)) return null;
  return a.peak_compute * (a.energy_per_op || 0) + (a.memory_bandwidth || 0) * (a.energy_per_byte || 0);
}

const CLOCK_UNITS = [
  { value: "MHz", label: "MHz" },
  { value: "GHz", label: "GHz" },
];
const CLOCK_FACTOR = { MHz: 1e6, GHz: 1e9 };

function fromArch(a, mode) {
  if (!a) {
    return { name: "", units: null, clock: null, clockUnit: "GHz", bw: null, epo: null, epb: null, description: "" };
  }
  const ghz = a.frequency >= 1e9;
  return {
    name: mode === "duplicate" ? `${a.name} (copy)`.slice(0, 64) : a.name,
    units: a.parallel_units,
    clock: roundSig(a.frequency / (ghz ? 1e9 : 1e6)),
    clockUnit: ghz ? "GHz" : "MHz",
    bw: roundSig(a.memory_bandwidth / 1e9),
    epo: roundSig(a.energy_per_op * 1e12),
    epb: roundSig(a.energy_per_byte * 1e12),
    description: mode === "duplicate" && a.kind === "preset" ? a.description || "" : a.description || "",
  };
}

function roundSig(v) {
  return isNum(v) ? Number(v.toPrecision(6)) : null;
}

export function ArchitectureDialog({ open, mode = "new", initial, onClose, onSaved }) {
  const [form, setForm] = useState(() => fromArch(initial, mode));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) {
      setForm(fromArch(initial, mode));
      setTouched(false);
      setError(null);
      setBusy(false);
    }
  }, [open, initial && initial.id, mode]);

  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
  const problems = {
    name: !form.name.trim() ? "Enter a name." : form.name.trim().length > 64 ? "Use at most 64 characters." : null,
    units: !(form.units > 0) ? "Enter the number of MAC units." : null,
    clock: !(form.clock > 0) ? "Enter the clock frequency." : null,
    bw: !(form.bw > 0) ? "Enter the memory bandwidth." : null,
    epo: !(form.epo >= 0) ? "Enter the energy per FLOP (0 or more)." : null,
    epb: !(form.epb >= 0) ? "Enter the energy per byte (0 or more)." : null,
  };
  const invalid = Object.values(problems).some(Boolean);
  const si = {
    parallel_units: form.units,
    frequency: form.clock > 0 ? form.clock * CLOCK_FACTOR[form.clockUnit] : null,
    memory_bandwidth: form.bw > 0 ? form.bw * 1e9 : null,
    energy_per_op: form.epo >= 0 ? form.epo * 1e-12 : null,
    energy_per_byte: form.epb >= 0 ? form.epb * 1e-12 : null,
  };
  const peak = si.parallel_units > 0 && si.frequency > 0 ? 2 * si.parallel_units * si.frequency : null;
  const ridge = peak && si.memory_bandwidth > 0 ? peak / si.memory_bandwidth : null;
  const power = peak !== null && isNum(si.energy_per_op) ? peak * si.energy_per_op + (si.memory_bandwidth || 0) * (si.energy_per_byte || 0) : null;

  const save = async () => {
    setTouched(true);
    if (invalid) return;
    setBusy(true);
    setError(null);
    const body = { name: form.name.trim(), ...si, description: form.description.trim() };
    try {
      const saved = mode === "edit" && initial
        ? await velo.put(`/api/architectures/${encodeURIComponent(initial.id)}`, body)
        : await velo.post("/api/architectures", body);
      toast.success(mode === "edit" ? `${saved.name} saved.` : `${saved.name} added to the hardware library.`);
      onSaved(saved);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const title = mode === "edit" ? `Edit ${initial ? initial.name : "architecture"}` : mode === "duplicate" ? "Duplicate as a custom architecture" : "New architecture";
  return html`<${Dialog}
    open=${open}
    size="md"
    title=${title}
    description="A hardware target for the roofline model: compute peak, memory bandwidth and energy."
    onClose=${onClose}
    footer=${html`
      <${Button} variant="secondary" onClick=${onClose}>Cancel</${Button}>
      <${Button} variant="primary" loading=${busy} onClick=${save}>${mode === "edit" ? "Save" : "Add architecture"}</${Button}>
    `}
  >
    <form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); save(); }}>
      <${Field} label="Name" required error=${touched ? problems.name : null}>
        <${Input} value=${form.name} onChange=${set("name")} maxlength="64" placeholder="e.g. Edge NPU 2 TOPS" autocomplete="off" />
      </${Field}>
      <div class="form-grid">
        <${Field}
          label="MAC units"
          required
          error=${touched ? problems.units : null}
          hint=${touched && problems.units ? null : "Multiply-accumulate units. For a GPU enter its CUDA cores: each does one FMA (2 FLOPs) per cycle."}
        >
          <${NumberInput} value=${form.units} onChange=${set("units")} min=${1} integer placeholder="e.g. 1024" />
        </${Field}>
        <${Field} label="Clock" required error=${touched ? problems.clock : null}>
          <div class="arch-clock">
            <${NumberInput} value=${form.clock} onChange=${set("clock")} min=${0} placeholder=${form.clockUnit === "GHz" ? "e.g. 1.0" : "e.g. 800"} />
            <${Segmented} size="sm" value=${form.clockUnit} onChange=${set("clockUnit")} options=${CLOCK_UNITS} ariaLabel="Clock unit" />
          </div>
        </${Field}>
      </div>
      <div class="form-grid">
        <${Field} label="Memory bandwidth" required error=${touched ? problems.bw : null}>
          <${NumberInput} value=${form.bw} onChange=${set("bw")} min=${0} unit="GB/s" placeholder="e.g. 100" />
        </${Field}>
        <${Field} label="Energy per FLOP" required error=${touched ? problems.epo : null}>
          <${NumberInput} value=${form.epo} onChange=${set("epo")} min=${0} unit="pJ" placeholder="e.g. 1.0" />
        </${Field}>
        <${Field} label="Energy per byte" required error=${touched ? problems.epb : null} hint=${touched && problems.epb ? null : "Of memory (DRAM) traffic"}>
          <${NumberInput} value=${form.epb} onChange=${set("epb")} min=${0} unit="pJ" placeholder="e.g. 3.0" />
        </${Field}>
      </div>
      <div class="arch-derived" aria-live="polite">
        <div class="arch-derived-item">
          <span class="arch-derived-label">Peak compute</span>
          <span class="arch-derived-value">${peak ? fmtFlopRate(peak) : DASH}</span>
        </div>
        <div class="arch-derived-item">
          <span class="arch-derived-label">Ridge point</span>
          <span class="arch-derived-value">${ridge ? fmtIntensity(ridge) : DASH}</span>
        </div>
        <div class="arch-derived-item">
          <span class="arch-derived-label" data-tip="Compute at its peak plus memory at full bandwidth">Power at peak</span>
          <span class="arch-derived-value">${isNum(power) ? fmtPower(power) : DASH}</span>
        </div>
      </div>
      <${Field} label="Description" hint="Optional: where the numbers come from.">
        <${Textarea} value=${form.description} onChange=${set("description")} rows=${2} maxlength="500" />
      </${Field}>
      ${error ? html`<${Callout} kind="error" title="The architecture was not saved">${errorMessage(error)}</${Callout}>` : null}
      <button type="submit" hidden></button>
    </form>
  </${Dialog}>`;
}

