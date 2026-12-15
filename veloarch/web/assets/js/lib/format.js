/**
 * Number, unit and date formatting used everywhere in the UI. Pure functions (no DOM, no Preact).
 * Missing values (null, undefined, NaN, "") always render as DASH ("–").
 *
 * Exports
 *   DASH                         "–", the placeholder for a missing value
 *   isNum(v)                     true for a finite number
 *   fmtNum(v, digits = 3)        significant digits with thousands separators: 1234.5 → "1,230", 0.012345 → "0.0123",
 *                                very large/small values in scientific form: 2.5e-7 → "2.5×10⁻⁷"
 *   fmtInt(v)                    exact integer with separators: 11689512 → "11,689,512"
 *   fmtSI(v, unit = "", digits)  SI prefixes f…P: fmtSI(2.59e-11, "J") → "25.9 pJ", fmtSI(4.37e12, "FLOP/s") → "4.37 TFLOP/s"
 *   fmtFlops(v)                  an operation count: 3.63e9 → "3.63 GFLOP"
 *   fmtFlopRate(v)               FLOP/s: 5.12e11 → "512 GFLOP/s"
 *   fmtBytes(v)                  decimal bytes: 57256608 → "57.3 MB"
 *   fmtByteRate(v)               bytes/s: 1.92e11 → "192 GB/s"
 *   fmtTime(seconds)             "850 µs", "12.4 ms", "3.2 s", "2 min 5 s", "1 h 4 min"
 *   fmtElapsed(seconds)          a running clock: "0:07", "12:05", "1:02:03"
 *   fmtEnergy(joules)            "4.1 mJ"
 *   fmtPower(watts)              "35.2 W"
 *   fmtFreq(hertz)               "1.71 GHz"
 *   fmtPct(fraction, digits = 1) 0.123 → "12.3%"
 *   fmtRatio(v, digits = 3)      1.0213 → "1.02×"
 *   fmtIntensity(v)              arithmetic intensity: 63.37 → "63.4 FLOP/B"
 *   fmtShape(shape)              [1, 3, 224, 224] → "1×3×224×224"
 *   parseShape(text)             "1,3,224,224" | "1x3x224x224" | "[1, 3, 224, 224]" → [1, 3, 224, 224];
 *                                throws Error with a plain message when invalid (rank 2..5, integers ≥ 1)
 *   toDate(value)                Date | null from an ISO string, a "YYYY-MM-DD" date, a Date or epoch milliseconds
 *   fmtDate(value, now?)         relative: "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", "3 Dec",
 *                                "3 Dec 2025" (date-only values: "today", "yesterday", …)
 *   fmtDateAbs(value)            absolute: "10 Dec 2026, 11:05" (date-only values: "10 Dec 2026")
 *   plural(n, one, many?)        "1 model", "3 models"
 *   truncateMiddle(text, max)    "wl_va_resnet…224x224"
 */

export const DASH = "–";
const LOCALE = "en-US";

export const isNum = (v) => typeof v === "number" && Number.isFinite(v);

const SUPERSCRIPT = { "-": "⁻", "+": "", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };

function trimZeros(s) {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

function scientific(v, digits) {
  const [mantissa, exponent] = v.toExponential(Math.max(0, digits - 1)).split("e");
  const sup = exponent.replace(/^\+/, "").split("").map((c) => SUPERSCRIPT[c] ?? c).join("");
  return `${trimZeros(mantissa)}×10${sup}`;
}

function grouped(v, maxFractionDigits = 12) {
  return v.toLocaleString(LOCALE, { maximumFractionDigits: maxFractionDigits });
}

export function fmtNum(v, digits = 3) {
  if (!isNum(v)) return DASH;
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 1e15 || a < 1e-4) return scientific(v, digits);
  return grouped(Number(v.toPrecision(digits)));
}

export function fmtInt(v) {
  if (!isNum(v)) return DASH;
  return Math.round(v).toLocaleString(LOCALE);
}

const PREFIXES = [
  [1e15, "P"], [1e12, "T"], [1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""],
  [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"], [1e-15, "f"],
];

export function fmtSI(v, unit = "", digits = 3) {
  if (!isNum(v)) return DASH;
  if (v === 0) return unit ? `0 ${unit}` : "0";
  const a = Math.abs(v);
  let i = PREFIXES.findIndex(([f]) => a >= f);
  if (i < 0) i = PREFIXES.length - 1;
  let mantissa = Number((v / PREFIXES[i][0]).toPrecision(digits));
  if (Math.abs(mantissa) >= 1000 && i > 0) {
    i -= 1;
    mantissa = Number((v / PREFIXES[i][0]).toPrecision(digits));
  }
  const text = grouped(mantissa, 6);
  const suffix = `${PREFIXES[i][1]}${unit}`;
  return suffix ? `${text} ${suffix}` : text;
}

/** SI with no prefixes below 1 (counts and sizes are never "milli"). */
function fmtSICount(v, unit) {
  if (isNum(v) && Math.abs(v) < 1 && v !== 0) return `${fmtNum(v)} ${unit}`;
  return fmtSI(v, unit);
}

export const fmtFlops = (v) => fmtSICount(v, "FLOP");
export const fmtFlopRate = (v) => fmtSICount(v, "FLOP/s");
export const fmtBytes = (v) => fmtSICount(v, "B");
export const fmtByteRate = (v) => fmtSICount(v, "B/s");
export const fmtEnergy = (j) => fmtSI(j, "J");
export const fmtPower = (w) => fmtSI(w, "W");
export const fmtFreq = (hz) => fmtSI(hz, "Hz");

export function fmtTime(seconds) {
  if (!isNum(seconds)) return DASH;
  if (seconds === 0) return "0 s";
  const a = Math.abs(seconds);
  if (a < 60) return fmtSI(seconds, "s");
  const sign = seconds < 0 ? "-" : "";
  if (a < 3600) {
    const m = Math.floor(a / 60);
    const s = Math.round(a - m * 60);
    return s === 60 ? `${sign}${m + 1} min` : `${sign}${m} min${s ? ` ${s} s` : ""}`;
  }
  const h = Math.floor(a / 3600);
  const m = Math.round((a - h * 3600) / 60);
  return `${sign}${h} h${m ? ` ${m} min` : ""}`;
}

export function fmtElapsed(seconds) {
  if (!isNum(seconds) || seconds < 0) return DASH;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function fmtPct(fraction, digits = 1) {
  if (!isNum(fraction)) return DASH;
  const p = fraction * 100;
  return `${Math.abs(p) >= 100 ? p.toFixed(0) : p.toFixed(digits)}%`;
}

export function fmtRatio(v, digits = 3) {
  if (!isNum(v)) return DASH;
  return `${fmtNum(v, digits)}×`;
}

export const fmtIntensity = (v) => (isNum(v) ? `${fmtNum(v)} FLOP/B` : DASH);

export function fmtShape(shape) {
  if (!Array.isArray(shape) || !shape.length) return DASH;
  return shape.join("×");
}

export function parseShape(text) {
  let parts;
  if (Array.isArray(text)) {
    parts = text;
  } else {
    const t = String(text ?? "").trim();
    if (!t) throw new Error("Enter an input shape, for example 1,3,224,224.");
    parts = t.replace(/^\[|\]$/g, "").split(/[\s,x×*]+/i).filter(Boolean);
  }
  const dims = parts.map((p) => Number(p));
  if (dims.some((d) => !Number.isInteger(d) || d < 1)) {
    throw new Error("Every dimension of the input shape must be a whole number of at least 1.");
  }
  if (dims.length < 2 || dims.length > 5) {
    throw new Error("The input shape needs 2 to 5 dimensions, for example 1,3,224,224.");
  }
  return dims;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function toDate(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" && DATE_ONLY.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const isDateOnly = (value) => typeof value === "string" && DATE_ONLY.test(value);
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function shortDate(d, now) {
  const opts = { day: "numeric", month: "short" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString("en-GB", opts);
}

export function fmtDate(value, now = new Date()) {
  const d = toDate(value);
  if (!d) return DASH;
  if (isDateOnly(value)) {
    const days = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
    if (days === 0) return "today";
    if (days === 1) return "yesterday";
    if (days > 1 && days < 7) return `${days} days ago`;
    return shortDate(d, now);
  }
  const diff = (now.getTime() - d.getTime()) / 1000;
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.max(1, Math.round(diff / 60))} min ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)} h ago`;
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return shortDate(d, now);
}

export function fmtDateAbs(value) {
  const d = toDate(value);
  if (!d) return DASH;
  if (isDateOnly(value)) return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function plural(n, one, many = `${one}s`) {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

export function truncateMiddle(text, max = 32) {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${s.slice(0, head)}…${s.slice(s.length - (keep - head))}`;
}
