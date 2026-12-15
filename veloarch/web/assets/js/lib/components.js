/**
 * VeloArch component library (Preact + htm). Monochrome, accessible, theme-aware; styles live in css/app.css.
 * Every component accepts `class` for extra classes. Change handlers receive the VALUE first (not the event):
 * onChange(value, event).
 *
 * Exports (props)
 *   Icon{name, size = 16, title, class, strokeWidth}  a Lucide icon from /assets/icons/icons.svg (run
 *       scripts/build_icons.py after using a new name). The helper icon() marks a name chosen at runtime
 *   Button{variant: "primary"|"secondary"|"ghost"|"danger"|"danger-ghost" = "secondary", size: "sm"|"md", icon,
 *       iconRight, loading, disabled, onClick, type = "button", title (tooltip), href (renders a link), target,
 *       download, ariaLabel, children}
 *   IconButton{icon, label (required: aria-label and tooltip), onClick, variant = "ghost", size, disabled, loading,
 *       href, pressed, tipSide}
 *   Field{label, hint, error, required, inline, id, children}  labels the control inside it (Input, NumberInput,
 *       Select, Textarea, Segmented, RadioGroup, FileDrop pick up its id / aria-describedby / aria-invalid)
 *   Input{value, onChange(text), type, placeholder, icon, suffix, invalid, mono, onEnter, disabled, ...attrs}
 *   Textarea{value, onChange(text), rows = 3, placeholder, invalid, mono, disabled, ...attrs}
 *   NumberInput{value, onChange(number|null), min, max, step, unit, placeholder, integer, disabled}
 *       empty → null (never 0); text that is not a number is shown as invalid and not reported
 *   Select{value, onChange(value), options: [{value, label, disabled}] | [{label, options: […]}] (groups) |
 *       ["a", "b"], placeholder, size: "sm"|"md", disabled}
 *   Checkbox{checked, onChange(bool), label, description, disabled, indeterminate}
 *   Toggle{checked, onChange(bool), label, description, disabled}
 *   RadioGroup{value, onChange(value), options: [{value, label, description, disabled}], name, inline, cards,
 *       ariaLabel}
 *   Segmented{value, onChange(value), options: [{value, label, icon, title, disabled}] | strings, size: "sm"|"md",
 *       ariaLabel, full, disabled}
 *   Tabs{tabs: [{id, label, icon, count, disabled}], value, onChange(id), variant: "underline"|"pill", ariaLabel}
 *       (arrow keys / Home / End move between tabs)
 *   Card{title, subtitle, actions, footer, padded = true, interactive, id, children}
 *   Section{title, description, actions, id, children}
 *   PageHeader{title, description, actions, breadcrumb: [{label, href}], meta, documentTitle = true}  also sets the
 *       browser tab title (documentTitle=false for a header that is not the page's own)
 *   Toolbar{children}, Spacer, Stack{gap = 8, children}, Row{gap = 8, align, justify, wrap, children}
 *   Table{columns: [{key, label, align: "left"|"right"|"center", sortable, sortValue(row), sortFirst: "asc"|"desc",
 *       render(row, index), cellStyle(row) (inline style of the cell, e.g. charts.heatStyle), width, title (header
 *       tooltip), muted, mono, nowrap, truncate, className}], rows,
 *       rowKey = "id" (string or (row, index) => key), onRowClick(row, event), sort: {key, dir}, onSort(sort)
 *       (controlled: you sort; without onSort the table sorts itself, starting from defaultSort), defaultSort,
 *       selectable, selected: [keys], onSelect(keys), empty (text or node), dense, stickyHeader, maxHeight,
 *       loading, rowClass(row), footer, ariaLabel}
 *   Pager{page (1-based), pageSize, total, onPage(page)}
 *   Badge{children, variant: "solid"|"outline"|"subtle" = "subtle", icon, title, size: "sm"|"md", mono}
 *   Stat{label, value, unit, hint, icon, title, loading}        KPI tile
 *   KeyValue{items: [[label, value]] | [{label, value}], dense}
 *   Callout{kind: "info"|"warning"|"error"|"success" = "info", title, children, actions, onDismiss, icon}
 *   EmptyState{icon = "inbox", title, description, action, bare, compact, children}
 *   Spinner{label, size = 16}
 *   Progress{value, max = 1, indeterminate, label, showValue = true, size: "md"|"lg"}
 *   Dialog{open, title, description, onClose, children, footer, size: "sm"|"md"|"lg"|"xl" = "md", dismissible = true,
 *       initialFocus (CSS selector inside the dialog, or "panel")}   focus trap, Esc, aria-modal, focus restore
 *   ConfirmDialog{open, title, message, confirmLabel, cancelLabel, danger, onConfirm (may return a promise: the
 *       button shows progress and an error stays in the dialog), onCancel, children}
 *   confirm({title, message, confirmLabel, cancelLabel, danger}) → Promise<boolean>
 *   Drawer{open, title, onClose, children, footer, width = 480}
 *   toast(message, {kind: "info"|"success"|"warning"|"error", title, duration, action: {label, onClick}}) → id;
 *       toast.success / .error / .warning / .info; dismissToast(id); <Toaster/>
 *   Tooltip{text, side: "top"|"bottom"|"right"|"left", children}   (any element with data-tip="…" gets the same
 *       tooltip; data-tip-side and data-tip-media="(media query)" refine it)
 *   FileDrop{accept (".pt,.pth"), onFile(File|null), label, hint, file, disabled, error, icon}
 *   Stepper{steps: [{id, label}] | strings, current (index or id), onStep(index) (makes done steps clickable)}
 *   Code{children (text), copy = true, maxHeight, wrap, inline}
 *   CopyButton{text (or () => text), label = "Copy", size, variant, iconOnly = true}
 *   SafeHtml{html}   sanitised HTML (allow-list) rendered as Preact nodes, styled by .prose
 *   ErrorPanel{error, onRetry, title, children}
 *   Loading{loading = true, label, children, minHeight}  with children: keeps them at 60 % opacity while reloading
 *   Menu{items: [{label, icon, onClick, href, danger, disabled, checked, hint, description} | {divider: true} |
 *       {group: "Label"}], label (trigger aria-label), icon = "ellipsis", align: "start"|"end", trigger(props) for a
 *       custom trigger element, size, variant, title}
 *   Popover{open, anchor (ref or element), onClose(refocus), align, side, matchWidth, role, ariaLabel, children}
 *   Portal{children}   renders into document.body (contexts keep working inside)
 *   RelTime{value}     relative date with the absolute date in a tooltip, refreshed every minute
 *   SearchInput{value, onChange(text), placeholder, ariaLabel, autoFocus}
 *   ErrorBoundary{title, children}  catches render errors below it and shows an ErrorPanel with "Try again" (the
 *       shell wraps every page in one; use it around risky widgets too)
 *   TooltipLayer, ConfirmHost, Toaster     overlays mounted once by the app shell
 *   ICON_SPRITE        the URL of the icon sprite
 *   cx(...classes)     joins truthy class names;  useUid(prefix) a stable unique id;  useMediaQuery(query) → bool
 *   createStore(initial) → {get, set(value|fn), subscribe(fn)}; useStore(store) → its value (re-renders on change)
 */
import {
  Component,
  createContext,
  h,
  html,
  render,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "./preact.js";
import { ApiError, errorMessage } from "./api.js";
import { DASH, fmtBytes, fmtDate, fmtDateAbs, fmtInt, toDate } from "./format.js";
import { useDocumentTitle } from "./router.js";

export const ICON_SPRITE = "/assets/icons/icons.svg";

// ------------------------------------------------------------------------------------------------ small utilities
export function cx(...classes) {
  return classes.filter(Boolean).join(" ");
}

let uidCounter = 0;
export function useUid(prefix = "va") {
  const ref = useRef(null);
  if (ref.current === null) {
    uidCounter += 1;
    ref.current = `${prefix}-${uidCounter}`;
  }
  return ref.current;
}

export function useMediaQuery(query) {
  const get = () => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const update = () => setMatches(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function createStore(initial) {
  let value = initial;
  const subscribers = new Set();
  return {
    get: () => value,
    set(next) {
      value = typeof next === "function" ? next(value) : next;
      subscribers.forEach((fn) => fn(value));
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}

export function useStore(store) {
  const [value, setValue] = useState(store.get());
  useEffect(() => {
    setValue(store.get());
    return store.subscribe(setValue);
  }, [store]);
  return value;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root) {
  if (!root) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => !el.hidden && el.getClientRects().length > 0);
}

// ------------------------------------------------------------------------------------------------ icons
/** Marks an icon name chosen at runtime so scripts/build_icons.py includes it: name=${dark ? icon("moon") : icon("sun")} */
export const icon = (name) => name;

export function Icon({ name, size = 16, title, class: cls, strokeWidth }) {
  const a11y = title ? { role: "img", "aria-label": title } : { "aria-hidden": "true" };
  return html`<svg
    class=${cx("icon", cls)}
    width=${size}
    height=${size}
    focusable="false"
    style=${strokeWidth ? `stroke-width:${strokeWidth}` : undefined}
    ...${a11y}
  >${title ? html`<title>${title}</title>` : null}<use href=${`${ICON_SPRITE}#${name}`} /></svg>`;
}

// ------------------------------------------------------------------------------------------------ buttons
export function Button({
  variant = "secondary",
  size = "md",
  icon: iconName,
  iconRight,
  loading = false,
  disabled = false,
  onClick,
  type = "button",
  title,
  href,
  target,
  download,
  ariaLabel,
  children,
  class: cls,
  ...rest
}) {
  const hasLabel = children !== undefined && children !== null && children !== false && children !== "";
  const iconSize = size === "sm" ? 14 : 16;
  const classes = cx(
    "btn",
    `btn-${variant}`,
    size === "sm" && "btn-sm",
    !hasLabel && (iconName || iconRight) && "btn-icon",
    loading && "is-loading",
    cls,
  );
  const inner = html`${loading
    ? html`<span class="spinner" style=${`width:${iconSize}px;height:${iconSize}px`} aria-hidden="true"></span>`
    : iconName
      ? html`<${Icon} name=${iconName} size=${iconSize} />`
      : null}${hasLabel ? html`<span class="btn-label">${children}</span>` : null}${iconRight && !loading
    ? html`<${Icon} name=${iconRight} size=${iconSize} />`
    : null}`;
  if (href) {
    return html`<a
      class=${classes}
      href=${disabled ? undefined : href}
      target=${target}
      rel=${target === "_blank" ? "noopener noreferrer" : undefined}
      download=${download}
      aria-disabled=${disabled ? "true" : undefined}
      aria-label=${ariaLabel}
      data-tip=${title}
      onClick=${onClick}
      ...${rest}
    >${inner}</a>`;
  }
  return html`<button
    type=${type}
    class=${classes}
    disabled=${disabled}
    aria-disabled=${loading ? "true" : undefined}
    aria-busy=${loading ? "true" : undefined}
    aria-label=${ariaLabel}
    data-tip=${title}
    onClick=${loading ? (e) => e.preventDefault() : onClick}
    ...${rest}
  >${inner}</button>`;
}

export function IconButton({ icon: iconName, label, onClick, variant = "ghost", size = "md", tipSide, pressed, ...rest }) {
  return html`<${Button}
    variant=${variant}
    size=${size}
    icon=${iconName}
    ariaLabel=${label}
    data-tip=${label}
    data-tip-side=${tipSide}
    aria-pressed=${pressed === undefined ? undefined : pressed ? "true" : "false"}
    onClick=${onClick}
    ...${rest}
  />`;
}

// ------------------------------------------------------------------------------------------------ form fields
const FieldCtx = createContext(null);

function useFieldProps({ id, invalid, required, describedBy }) {
  const field = useContext(FieldCtx);
  return {
    id: id || (field && field.id),
    "aria-describedby": describedBy || (field && field.describedBy) || undefined,
    "aria-invalid": invalid || (field && field.invalid) ? "true" : undefined,
    required: required ?? (field && field.required) ?? undefined,
  };
}

export function Field({ label, hint, error, required, inline, id, children, class: cls }) {
  const auto = useUid("field");
  const fid = id || auto;
  const hintId = hint ? `${fid}-hint` : null;
  const errorId = error ? `${fid}-error` : null;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;
  const ctx = useMemo(
    () => ({ id: fid, labelId: `${fid}-label`, describedBy, invalid: !!error, required: !!required }),
    [fid, describedBy, error, required],
  );
  return html`<div class=${cx("field", inline && "field-inline", error && "has-error", cls)}>
    ${label
      ? html`<label class="field-label" id=${ctx.labelId} for=${fid}>${label}${required
          ? html`<span class="field-req" aria-hidden="true">*</span>`
          : null}</label>`
      : null}
    <div class="field-control">
      <${FieldCtx.Provider} value=${ctx}>${children}</${FieldCtx.Provider}>
      ${hint ? html`<p class="field-hint" id=${hintId}>${hint}</p>` : null}
      ${error
        ? html`<p class="field-error" id=${errorId}><${Icon} name="circle-alert" size=${13} /><span>${error}</span></p>`
        : null}
    </div>
  </div>`;
}

export function Input({
  value,
  onChange,
  type = "text",
  icon: iconName,
  suffix,
  invalid,
  mono,
  onEnter,
  id,
  required,
  disabled,
  class: cls,
  ...rest
}) {
  const fp = useFieldProps({ id, invalid, required });
  const handlers = {
    onInput: (e) => onChange && onChange(e.currentTarget.value, e),
    onKeyDown: onEnter
      ? (e) => {
          if (e.key === "Enter" && !e.isComposing) onEnter(e);
        }
      : undefined,
  };
  if (!iconName && !suffix) {
    return html`<input
      class=${cx("input", mono && "mono", cls)}
      type=${type}
      value=${value ?? ""}
      disabled=${disabled}
      ...${fp}
      ...${handlers}
      ...${rest}
    />`;
  }
  return html`<div class=${cx("input-wrap", mono && "mono", fp["aria-invalid"] && "is-invalid", disabled && "is-disabled", cls)}>
    ${iconName ? html`<${Icon} name=${iconName} size=${14} class="input-icon" />` : null}
    <input type=${type} value=${value ?? ""} disabled=${disabled} ...${fp} ...${handlers} ...${rest} />
    ${suffix ? html`<span class="input-suffix">${suffix}</span>` : null}
  </div>`;
}

export function Textarea({ value, onChange, rows = 3, invalid, mono, id, required, class: cls, ...rest }) {
  const fp = useFieldProps({ id, invalid, required });
  return html`<textarea
    class=${cx("textarea", mono && "mono", cls)}
    rows=${rows}
    value=${value ?? ""}
    onInput=${(e) => onChange && onChange(e.currentTarget.value, e)}
    ...${fp}
    ...${rest}
  ></textarea>`;
}

function parseNumber(text) {
  const t = String(text ?? "").trim().replace(/[\s_]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step,
  unit,
  placeholder,
  integer = false,
  invalid,
  id,
  required,
  disabled,
  class: cls,
  ...rest
}) {
  const [text, setText] = useState(value === null || value === undefined ? "" : String(value));
  useEffect(() => {
    // follow changes made by the parent (a reset, a preset); the user's own typing already matches `value`
    const current = value === undefined ? null : value;
    if (parseNumber(text) !== current) setText(current === null ? "" : String(current));
  }, [value]);
  const parsed = parseNumber(text);
  const bad =
    Number.isNaN(parsed) ||
    (parsed !== null && ((integer && !Number.isInteger(parsed)) || (min !== undefined && parsed < min) || (max !== undefined && parsed > max)));
  const fp = useFieldProps({ id, invalid: invalid || bad, required });
  const onInput = (e) => {
    const t = e.currentTarget.value;
    setText(t);
    const n = parseNumber(t);
    if (!Number.isNaN(n) && onChange) onChange(n, e);
  };
  const onKeyDown = (e) => {
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || !step || disabled) return;
    e.preventDefault();
    const base = parseNumber(text);
    const start = Number.isNaN(base) || base === null ? (min ?? 0) : base;
    let next = start + (e.key === "ArrowUp" ? step : -step);
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    next = Number(next.toPrecision(12));
    setText(String(next));
    if (onChange) onChange(next, e);
  };
  const rangeTip =
    min !== undefined || max !== undefined
      ? `Allowed: ${min !== undefined ? `≥ ${min}` : ""}${min !== undefined && max !== undefined ? " and " : ""}${max !== undefined ? `≤ ${max}` : ""}`
      : undefined;
  return html`<div class=${cx("input-wrap input-num", fp["aria-invalid"] && "is-invalid", disabled && "is-disabled", cls)}>
    <input
      type="text"
      inputmode=${integer ? "numeric" : "decimal"}
      autocomplete="off"
      spellcheck="false"
      value=${text}
      placeholder=${placeholder}
      disabled=${disabled}
      title=${bad ? rangeTip || "Enter a number" : undefined}
      onInput=${onInput}
      onKeyDown=${onKeyDown}
      ...${fp}
      ...${rest}
    />
    ${unit ? html`<span class="input-suffix">${unit}</span>` : null}
  </div>`;
}

export function Select({ value, onChange, options = [], placeholder, size = "md", disabled, id, invalid, required, class: cls, ...rest }) {
  const fp = useFieldProps({ id, invalid, required });
  const flat = [];
  const option = (o) => {
    const item = typeof o === "object" && o !== null ? o : { value: o, label: String(o) };
    const index = flat.push(item) - 1;
    return html`<option key=${index} value=${String(index)} disabled=${item.disabled}>${item.label ?? String(item.value)}</option>`;
  };
  const nodes = options.map((o, gi) =>
    o && typeof o === "object" && Array.isArray(o.options)
      ? html`<optgroup key=${`g${gi}`} label=${o.label}>${o.options.map(option)}</optgroup>`
      : option(o),
  );
  const selected = flat.findIndex((o) => o.value === value || (value !== null && value !== undefined && String(o.value) === String(value)));
  return html`<div class=${cx("select", size === "sm" && "select-sm", cls)}>
    <select
      value=${selected >= 0 ? String(selected) : ""}
      disabled=${disabled}
      onChange=${(e) => {
        const item = flat[Number(e.currentTarget.value)];
        if (item && onChange) onChange(item.value, e);
      }}
      ...${fp}
      ...${rest}
    >
      ${selected < 0 ? html`<option value="" disabled>${placeholder || "Select…"}</option>` : null}
      ${nodes}
    </select>
    <${Icon} name="chevron-down" size=${14} class="select-chevron" />
  </div>`;
}

export function Checkbox({ checked, onChange, label, description, disabled, indeterminate, class: cls, ...rest }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate, checked]);
  const box = html`<input
    ref=${ref}
    type="checkbox"
    class=${cx("checkbox", !label && cls)}
    checked=${!!checked}
    disabled=${disabled}
    onChange=${(e) => onChange && onChange(e.currentTarget.checked, e)}
    ...${rest}
  />`;
  if (!label) return box;
  return html`<label class=${cx("check", disabled && "is-disabled", cls)}>
    ${box}
    <span class="check-text">
      <span class="check-label">${label}</span>
      ${description ? html`<span class="check-desc">${description}</span>` : null}
    </span>
  </label>`;
}

export function Toggle({ checked, onChange, label, description, disabled, id, class: cls, ...rest }) {
  const fp = useFieldProps({ id });
  const button = html`<button
    type="button"
    role="switch"
    class="toggle"
    id=${fp.id}
    aria-describedby=${fp["aria-describedby"]}
    aria-checked=${checked ? "true" : "false"}
    disabled=${disabled}
    onClick=${() => onChange && onChange(!checked)}
    ...${rest}
  ><span class="toggle-thumb"></span></button>`;
  if (!label) return button;
  return html`<label class=${cx("toggle-row", disabled && "is-disabled", cls)}>
    ${button}
    <span class="check-text">
      <span class="check-label">${label}</span>
      ${description ? html`<span class="check-desc">${description}</span>` : null}
    </span>
  </label>`;
}

export function RadioGroup({ value, onChange, options = [], name, inline, cards, ariaLabel, disabled, class: cls }) {
  const field = useContext(FieldCtx);
  const auto = useUid("radio");
  const groupName = name || auto;
  return html`<div
    class=${cx(cards ? "radio-cards" : "radio-group", inline && "is-inline", cls)}
    role="radiogroup"
    aria-label=${ariaLabel}
    aria-labelledby=${!ariaLabel && field ? field.labelId : undefined}
  >
    ${options.map((o) => {
      const item = typeof o === "object" ? o : { value: o, label: String(o) };
      const on = item.value === value;
      return html`<label key=${String(item.value)} class=${cx("check", (disabled || item.disabled) && "is-disabled", on && "is-checked")}>
        <input
          type="radio"
          class="radio"
          name=${groupName}
          checked=${on}
          disabled=${disabled || item.disabled}
          onChange=${() => onChange && onChange(item.value)}
        />
        <span class="check-text">
          <span class="check-label">${item.label}</span>
          ${item.description ? html`<span class="check-desc">${item.description}</span>` : null}
        </span>
      </label>`;
    })}
  </div>`;
}

function rovingMove(event, index, count, isDisabled, select) {
  const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  let target = null;
  if (event.key in keys) {
    for (let k = 1; k <= count; k++) {
      const j = (index + keys[event.key] * k + count) % count;
      if (!isDisabled(j)) {
        target = j;
        break;
      }
    }
  } else if (event.key === "Home" || event.key === "End") {
    const order = [...Array(count).keys()];
    if (event.key === "End") order.reverse();
    target = order.find((j) => !isDisabled(j)) ?? null;
  }
  if (target === null) return;
  event.preventDefault();
  select(target);
}

export function Segmented({ value, onChange, options = [], size = "md", ariaLabel, full, disabled, class: cls }) {
  const field = useContext(FieldCtx);
  const opts = options.map((o) => (typeof o === "object" ? o : { value: o, label: String(o) }));
  const refs = useRef([]);
  const current = opts.findIndex((o) => o.value === value);
  return html`<div
    class=${cx("segmented", size === "sm" && "segmented-sm", full && "is-full", cls)}
    role="radiogroup"
    aria-label=${ariaLabel}
    aria-labelledby=${!ariaLabel && field ? field.labelId : undefined}
  >
    ${opts.map((o, i) => {
      const on = i === current;
      return html`<button
        key=${String(o.value)}
        type="button"
        role="radio"
        aria-checked=${on ? "true" : "false"}
        tabindex=${on || (current < 0 && i === 0) ? 0 : -1}
        class=${cx("seg-item", !o.label && o.icon && "is-icon")}
        disabled=${disabled || o.disabled}
        aria-label=${!o.label ? o.title : undefined}
        data-tip=${o.title}
        ref=${(el) => {
          refs.current[i] = el;
        }}
        onClick=${() => onChange && onChange(o.value)}
        onKeyDown=${(e) =>
          rovingMove(e, i, opts.length, (j) => disabled || opts[j].disabled, (j) => {
            onChange && onChange(opts[j].value);
            refs.current[j] && refs.current[j].focus();
          })}
      >${o.icon ? html`<${Icon} name=${o.icon} size=${14} />` : null}${o.label ? html`<span>${o.label}</span>` : null}</button>`;
    })}
  </div>`;
}

export function Tabs({ tabs = [], value, onChange, variant = "underline", ariaLabel, class: cls }) {
  const refs = useRef([]);
  const current = tabs.findIndex((t) => t.id === value);
  return html`<div class=${cx("tabs", variant === "pill" && "tabs-pill", cls)} role="tablist" aria-label=${ariaLabel}>
    ${tabs.map((t, i) => {
      const on = i === current;
      return html`<button
        key=${t.id}
        type="button"
        role="tab"
        class="tab"
        aria-selected=${on ? "true" : "false"}
        tabindex=${on || (current < 0 && i === 0) ? 0 : -1}
        disabled=${t.disabled}
        ref=${(el) => {
          refs.current[i] = el;
        }}
        onClick=${() => onChange && onChange(t.id)}
        onKeyDown=${(e) =>
          rovingMove(e, i, tabs.length, (j) => tabs[j].disabled, (j) => {
            onChange && onChange(tabs[j].id);
            refs.current[j] && refs.current[j].focus();
          })}
      >${t.icon ? html`<${Icon} name=${t.icon} size=${15} />` : null}<span>${t.label}</span>${t.count !== undefined && t.count !== null
        ? html`<span class="tab-count">${typeof t.count === "number" ? fmtInt(t.count) : t.count}</span>`
        : null}</button>`;
    })}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ layout
export function Card({ title, subtitle, actions, footer, padded = true, interactive, id, children, class: cls }) {
  const head = title || subtitle || actions;
  return html`<section class=${cx("card", interactive && "is-interactive", cls)} id=${id}>
    ${head
      ? html`<header class="card-head">
          <div class="card-titles">
            ${title ? html`<h3 class="card-title">${title}</h3>` : null}
            ${subtitle ? html`<p class="card-subtitle">${subtitle}</p>` : null}
          </div>
          ${actions ? html`<div class="card-actions">${actions}</div>` : null}
        </header>`
      : null}
    <div class=${cx("card-body", !padded && "is-flush")}>${children}</div>
    ${footer ? html`<footer class="card-foot">${footer}</footer>` : null}
  </section>`;
}

export function Section({ title, description, actions, id, children, class: cls }) {
  return html`<section class=${cx("section", cls)} id=${id}>
    ${title || actions
      ? html`<div class="section-head">
          <div class="section-head-text">
            ${title ? html`<h2 class="section-title">${title}</h2>` : null}
            ${description ? html`<p class="section-desc">${description}</p>` : null}
          </div>
          ${actions ? html`<div class="section-actions">${actions}</div>` : null}
        </div>`
      : null}
    ${children}
  </section>`;
}

export function PageHeader({ title, description, actions, breadcrumb, meta, documentTitle = true, class: cls }) {
  useDocumentTitle(documentTitle && typeof title === "string" ? title : null);
  return html`<header class=${cx("page-header", cls)}>
    <div class="page-header-text">
      ${breadcrumb && breadcrumb.length
        ? html`<nav class="breadcrumb" aria-label="Breadcrumb">
            ${breadcrumb.map(
              (b, i) => html`${i > 0 ? html`<${Icon} name="chevron-right" size=${12} />` : null}${b.href
                ? html`<a href=${b.href}>${b.label}</a>`
                : html`<span aria-current="page">${b.label}</span>`}`,
            )}
          </nav>`
        : null}
      <h1 class="page-title">${title}</h1>
      ${description ? html`<p class="page-desc">${description}</p>` : null}
      ${meta ? html`<div class="page-meta">${meta}</div>` : null}
    </div>
    ${actions ? html`<div class="page-actions">${actions}</div>` : null}
  </header>`;
}

export const Toolbar = ({ children, class: cls }) => html`<div class=${cx("toolbar", cls)}>${children}</div>`;
export const Spacer = () => html`<span class="spacer" aria-hidden="true"></span>`;
export const Stack = ({ gap = 8, children, class: cls }) =>
  html`<div class=${cx("stack", cls)} style=${`gap:${gap}px`}>${children}</div>`;
export const Row = ({ gap = 8, align, justify, wrap, children, class: cls }) =>
  html`<div
    class=${cx("row", wrap && "row-wrap", cls)}
    style=${`gap:${gap}px;${align ? `align-items:${align};` : ""}${justify ? `justify-content:${justify};` : ""}`}
  >${children}</div>`;

// ------------------------------------------------------------------------------------------------ tables
const isMissing = (v) => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));

function compareValues(a, b) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

export function Table({
  columns = [],
  rows = [],
  rowKey = "id",
  onRowClick,
  sort,
  onSort,
  defaultSort = null,
  selectable,
  selected = [],
  onSelect,
  empty = "Nothing to show yet.",
  dense,
  stickyHeader,
  maxHeight,
  loading,
  rowClass,
  footer,
  ariaLabel,
  class: cls,
}) {
  const [localSort, setLocalSort] = useState(defaultSort);
  const controlled = typeof onSort === "function";
  const activeSort = controlled ? sort : localSort;
  const keyOf = (row, i) => (typeof rowKey === "function" ? rowKey(row, i) : (row && row[rowKey]) ?? i);

  const sorted = useMemo(() => {
    if (controlled || !activeSort || !activeSort.key) return rows;
    const col = columns.find((c) => c.key === activeSort.key);
    if (!col) return rows;
    const get = col.sortValue || ((r) => r[col.key]);
    const dir = activeSort.dir === "desc" ? -1 : 1;
    return rows
      .map((row, i) => ({ row, i, v: get(row) }))
      .sort((x, y) => {
        const mx = isMissing(x.v);
        const my = isMissing(y.v);
        if (mx || my) return mx && my ? x.i - y.i : mx ? 1 : -1;
        return dir * compareValues(x.v, y.v) || x.i - y.i;
      })
      .map((x) => x.row);
  }, [rows, columns, activeSort && activeSort.key, activeSort && activeSort.dir, controlled]);

  const toggleSort = (col) => {
    const first = col.sortFirst || (col.align === "right" ? "desc" : "asc");
    const next =
      activeSort && activeSort.key === col.key
        ? { key: col.key, dir: activeSort.dir === "asc" ? "desc" : "asc" }
        : { key: col.key, dir: first };
    if (controlled) onSort(next);
    else setLocalSort(next);
  };

  const selectedSet = new Set(selected);
  const keys = sorted.map(keyOf);
  const allOn = keys.length > 0 && keys.every((k) => selectedSet.has(k));
  const someOn = keys.some((k) => selectedSet.has(k));
  const setRow = (key, on) => {
    if (!onSelect) return;
    const next = new Set(selected);
    if (on) next.add(key);
    else next.delete(key);
    onSelect([...next]);
  };
  const setAll = (on) => {
    if (!onSelect) return;
    const next = new Set(selected);
    keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
    onSelect([...next]);
  };

  const alignClass = (c) => (c.align === "right" ? "num" : c.align === "center" ? "center" : null);
  const colCount = columns.length + (selectable ? 1 : 0);
  const interactive = (e) => e.target.closest("a, button, input, select, textarea, label, [role='menu']");

  return html`<div
    class=${cx("table-wrap", stickyHeader && "is-sticky", loading && sorted.length && "is-reloading", cls)}
    style=${maxHeight ? `max-height:${typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight}` : undefined}
  >
    <table class=${cx("table", dense && "is-dense")} aria-label=${ariaLabel} aria-busy=${loading ? "true" : undefined}>
      <colgroup>
        ${selectable ? html`<col style="width:40px" />` : null}
        ${columns.map((c) => html`<col key=${c.key} style=${c.width ? `width:${typeof c.width === "number" ? `${c.width}px` : c.width}` : undefined} />`)}
      </colgroup>
      <thead>
        <tr>
          ${selectable
            ? html`<th class="col-check" scope="col">
                <${Checkbox}
                  checked=${allOn}
                  indeterminate=${!allOn && someOn}
                  onChange=${setAll}
                  aria-label=${allOn ? "Clear the selection" : "Select all rows"}
                />
              </th>`
            : null}
          ${columns.map((c) => {
            const isSorted = activeSort && activeSort.key === c.key;
            const ariaSort = isSorted ? (activeSort.dir === "desc" ? "descending" : "ascending") : c.sortable ? "none" : undefined;
            const label = c.title
              ? html`<span class="th-tip" data-tip=${c.title}>${c.label}</span>`
              : html`<span>${c.label}</span>`;
            return html`<th key=${c.key} scope="col" class=${cx(alignClass(c), c.className)} aria-sort=${ariaSort}>
              ${c.sortable
                ? html`<button type="button" class=${cx("th-sort", isSorted && "is-sorted")} onClick=${() => toggleSort(c)}>
                    ${label}
                    <${Icon}
                      name=${isSorted ? (activeSort.dir === "desc" ? icon("arrow-down") : icon("arrow-up")) : icon("arrow-up-down")}
                      size=${12}
                      class="sort-icon"
                    />
                  </button>`
                : label}
            </th>`;
          })}
        </tr>
      </thead>
      <tbody>
        ${loading && !sorted.length
          ? html`<tr class="table-loading"><td colspan=${colCount} class="table-empty"><${Spinner} label="Loading…" /></td></tr>`
          : !sorted.length
            ? html`<tr><td colspan=${colCount} class="table-empty">${empty}</td></tr>`
            : sorted.map((row, i) => {
                const key = keyOf(row, i);
                const on = selectedSet.has(key);
                return html`<tr
                  key=${key}
                  class=${cx(onRowClick && "is-clickable", on && "is-selected", rowClass && rowClass(row))}
                  tabindex=${onRowClick ? 0 : undefined}
                  aria-selected=${selectable ? (on ? "true" : "false") : undefined}
                  onClick=${onRowClick
                    ? (e) => {
                        if (!interactive(e)) onRowClick(row, e);
                      }
                    : undefined}
                  onKeyDown=${onRowClick
                    ? (e) => {
                        if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                          e.preventDefault();
                          onRowClick(row, e);
                        }
                      }
                    : undefined}
                >
                  ${selectable
                    ? html`<td class="col-check">
                        <${Checkbox} checked=${on} onChange=${(v) => setRow(key, v)} aria-label="Select row" />
                      </td>`
                    : null}
                  ${columns.map((c) => {
                    const v = c.render ? c.render(row, i) : row[c.key];
                    return html`<td
                      key=${c.key}
                      class=${cx(
                        alignClass(c),
                        c.muted && "cell-muted",
                        c.mono && "cell-mono",
                        c.nowrap && "cell-nowrap",
                        c.truncate && "cell-truncate",
                        c.className,
                      )}
                      style=${c.cellStyle ? c.cellStyle(row) : undefined}
                      title=${c.truncate && typeof v === "string" ? v : undefined}
                    >${isMissing(v) ? html`<span class="dash">${DASH}</span>` : v}</td>`;
                  })}
                </tr>`;
              })}
      </tbody>
    </table>
    ${footer ? html`<div class="table-foot">${footer}</div>` : null}
  </div>`;
}

export function Pager({ page = 1, pageSize = 100, total = 0, onPage, class: cls }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  const go = (p) => onPage && onPage(Math.min(pages, Math.max(1, p)));
  return html`<div class=${cx("pager", cls)}>
    <span class="pager-info">${fmtInt(from)}–${fmtInt(to)} of ${fmtInt(total)}</span>
    <div class="pager-controls">
      <${IconButton} icon="chevrons-left" label="First page" size="sm" disabled=${page <= 1} onClick=${() => go(1)} />
      <${IconButton} icon="chevron-left" label="Previous page" size="sm" disabled=${page <= 1} onClick=${() => go(page - 1)} />
      <span class="pager-page">Page ${fmtInt(page)} of ${fmtInt(pages)}</span>
      <${IconButton} icon="chevron-right" label="Next page" size="sm" disabled=${page >= pages} onClick=${() => go(page + 1)} />
      <${IconButton} icon="chevrons-right" label="Last page" size="sm" disabled=${page >= pages} onClick=${() => go(pages)} />
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ display
export function Badge({ children, variant = "subtle", icon: iconName, title, size = "md", mono, class: cls }) {
  return html`<span class=${cx("badge", `badge-${variant}`, size === "sm" && "badge-sm", mono && "mono", cls)} data-tip=${title}>
    ${iconName ? html`<${Icon} name=${iconName} size=${12} />` : null}${children}
  </span>`;
}

export function Stat({ label, value, unit, hint, icon: iconName, title, loading, class: cls }) {
  return html`<div class=${cx("stat", cls)} data-tip=${title}>
    <div class="stat-label">${iconName ? html`<${Icon} name=${iconName} size=${14} />` : null}<span class="truncate">${label}</span></div>
    <div class="stat-value">
      ${loading
        ? html`<${Spinner} />`
        : html`<span class="truncate">${value === null || value === undefined || value === "" ? DASH : value}</span>${unit
            ? html`<span class="stat-unit">${unit}</span>`
            : null}`}
    </div>
    ${hint ? html`<div class="stat-hint">${hint}</div>` : null}
  </div>`;
}

export function KeyValue({ items = [], dense, class: cls }) {
  return html`<dl class=${cx("kv", dense && "is-dense", cls)}>
    ${items.filter(Boolean).map((item, i) => {
      const [k, v] = Array.isArray(item) ? item : [item.label, item.value];
      return html`<${KVPair} key=${i} k=${k} v=${v} />`;
    })}
  </dl>`;
}

function KVPair({ k, v }) {
  return html`<dt>${k}</dt><dd>${v === null || v === undefined || v === "" ? html`<span class="dash">${DASH}</span>` : v}</dd>`;
}

const CALLOUT_ICONS = { info: icon("info"), warning: icon("triangle-alert"), error: icon("circle-x"), success: icon("circle-check") };

export function Callout({ kind = "info", title, children, actions, onDismiss, icon: iconName, class: cls }) {
  return html`<div class=${cx("callout", `callout-${kind}`, cls)} role=${kind === "error" ? "alert" : undefined}>
    <${Icon} name=${iconName || CALLOUT_ICONS[kind] || CALLOUT_ICONS.info} class="callout-icon" />
    <div class="callout-body">
      ${title ? html`<p class="callout-title">${title}</p>` : null}
      ${children !== undefined && children !== null && children !== false ? html`<div class="callout-text">${children}</div>` : null}
      ${actions ? html`<div class="callout-actions">${actions}</div>` : null}
    </div>
    ${onDismiss ? html`<${IconButton} icon="x" label="Dismiss" size="sm" class="callout-close" onClick=${onDismiss} />` : null}
  </div>`;
}

export function EmptyState({ icon: iconName = icon("inbox"), title, description, action, bare, compact, children, class: cls }) {
  return html`<div class=${cx("empty", bare && "is-bare", compact && "is-compact", cls)}>
    <div class="empty-icon" aria-hidden="true"><${Icon} name=${iconName} size=${compact ? 18 : 20} /></div>
    ${title ? html`<h3 class="empty-title">${title}</h3>` : null}
    ${description ? html`<p class="empty-desc">${description}</p>` : null}
    ${action ? html`<div class="empty-actions">${action}</div>` : null}
    ${children}
  </div>`;
}

export function Spinner({ label, size = 16, class: cls }) {
  return html`<span class=${cx("spinner-wrap", cls)} role="status">
    <span class="spinner" style=${`width:${size}px;height:${size}px`} aria-hidden="true"></span>
    ${label ? html`<span class="spinner-label">${label}</span>` : html`<span class="sr-only">Loading</span>`}
  </span>`;
}

export function Progress({ value, max = 1, indeterminate, label, showValue = true, size = "md", class: cls }) {
  const pct =
    indeterminate || value === null || value === undefined || !max
      ? null
      : Math.min(100, Math.max(0, (Number(value) / Number(max)) * 100));
  return html`<div class=${cx("progress-block", cls)}>
    ${label || (showValue && pct !== null)
      ? html`<div class="progress-meta">
          <span>${label}</span>
          ${showValue && pct !== null ? html`<span class="num">${Math.floor(pct)}%</span>` : null}
        </div>`
      : null}
    <div
      class=${cx("progress", size === "lg" && "progress-lg", pct === null && "is-indeterminate")}
      role="progressbar"
      aria-label=${typeof label === "string" ? label : "Progress"}
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow=${pct === null ? undefined : Math.round(pct)}
    >
      <div class="progress-bar" style=${pct === null ? undefined : `width:${pct}%`}></div>
    </div>
  </div>`;
}

export function RelTime({ value, class: cls }) {
  useMinuteTick();
  const d = toDate(value);
  if (!d) return html`<span class="dash">${DASH}</span>`;
  return html`<time class=${cls} datetime=${d.toISOString()} data-tip=${fmtDateAbs(value)}>${fmtDate(value)}</time>`;
}

const minuteListeners = new Set();
let minuteTimer = 0;
function useMinuteTick() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const tick = () => setTick((t) => t + 1);
    minuteListeners.add(tick);
    if (!minuteTimer) minuteTimer = window.setInterval(() => minuteListeners.forEach((fn) => fn()), 60000);
    return () => {
      minuteListeners.delete(tick);
      if (!minuteListeners.size) {
        window.clearInterval(minuteTimer);
        minuteTimer = 0;
      }
    };
  }, []);
}

export function SearchInput({ value, onChange, placeholder = "Search", ariaLabel, autoFocus, class: cls }) {
  return html`<div class=${cx("input-wrap search-input", cls)}>
    <${Icon} name="search" size=${14} class="input-icon" />
    <input
      type="search"
      value=${value ?? ""}
      placeholder=${placeholder}
      aria-label=${ariaLabel || placeholder}
      autofocus=${autoFocus}
      onInput=${(e) => onChange && onChange(e.currentTarget.value)}
      onKeyDown=${(e) => {
        if (e.key === "Escape" && value) {
          e.stopPropagation();
          onChange && onChange("");
        }
      }}
    />
    ${value ? html`<${IconButton} icon="x" label="Clear search" size="sm" class="input-clear" onClick=${() => onChange && onChange("")} />` : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ portal and layers
function ContextBridge(props) {
  // Preact's legacy-context hook: hands the parent tree's context providers to the separately rendered portal tree
  this.getChildContext = () => props.context;
  return props.children;
}

export function Portal({ children }, context) {
  const host = useMemo(() => {
    const el = document.createElement("div");
    el.className = "portal";
    return el;
  }, []);
  useLayoutEffect(() => {
    document.body.appendChild(host);
    return () => {
      render(null, host);
      host.remove();
    };
  }, [host]);
  useLayoutEffect(() => {
    render(h(ContextBridge, { context }, children), host);
  });
  return null;
}

const layers = [];

/** Registers an overlay layer: Esc closes only the top layer; modal layers trap Tab and lock the page scroll. */
function useLayer(ref, { onClose, modal = false, initialFocus, restoreFocus = true }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return undefined;
    const opener = document.activeElement;
    layers.push(panel);
    if (modal) {
      document.documentElement.classList.add("has-modal");
      let target = null;
      if (initialFocus === "panel") target = panel;
      else if (typeof initialFocus === "string") target = panel.querySelector(initialFocus);
      if (!target) {
        const body = panel.querySelector(".dialog-body, .drawer-body") || panel;
        target =
          body.querySelector("input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled])") ||
          focusables(body)[0] ||
          [...panel.querySelectorAll(".dialog-foot .btn:not(:disabled), .drawer-foot .btn:not(:disabled)")].pop() ||
          panel;
      }
      target.focus({ preventScroll: true });
    }
    const onKey = (e) => {
      if (layers[layers.length - 1] !== panel) return;
      if (e.key === "Escape") {
        if (onCloseRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }
      if (e.key === "Tab" && modal) {
        const items = focusables(panel);
        if (!items.length) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (!panel.contains(active)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && (active === first || active === panel)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      const i = layers.indexOf(panel);
      if (i >= 0) layers.splice(i, 1);
      if (modal && !layers.some((l) => l.getAttribute("aria-modal") === "true")) {
        document.documentElement.classList.remove("has-modal");
      }
      if (modal && restoreFocus && opener && opener.isConnected && typeof opener.focus === "function") {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
}

// ------------------------------------------------------------------------------------------------ dialogs
export function Dialog(props) {
  if (!props.open) return null;
  return html`<${Portal}><${DialogPanel} ...${props} /></${Portal}>`;
}

function DialogPanel({ title, description, onClose, children, footer, size = "md", dismissible = true, initialFocus, class: cls }) {
  const panel = useRef(null);
  const titleId = useUid("dialog-title");
  const descId = useUid("dialog-desc");
  const close = dismissible && onClose ? onClose : null;
  useLayer(panel, { onClose: close, modal: true, initialFocus });
  const downOnOverlay = useRef(false);
  return html`<div
    class="overlay"
    onMouseDown=${(e) => {
      downOnOverlay.current = e.target === e.currentTarget;
    }}
    onClick=${(e) => {
      if (downOnOverlay.current && e.target === e.currentTarget && close) close();
    }}
  >
    <div
      ref=${panel}
      class=${cx("dialog", `dialog-${size}`, cls)}
      role="dialog"
      aria-modal="true"
      aria-labelledby=${titleId}
      aria-describedby=${description ? descId : undefined}
      tabindex="-1"
    >
      <header class="dialog-head">
        <div class="dialog-titles">
          <h2 class="dialog-title" id=${titleId}>${title}</h2>
          ${description ? html`<p class="dialog-desc" id=${descId}>${description}</p>` : null}
        </div>
        ${close ? html`<${IconButton} icon="x" label="Close" size="sm" onClick=${close} />` : null}
      </header>
      <div class="dialog-body">${children}</div>
      ${footer ? html`<footer class="dialog-foot">${footer}</footer>` : null}
    </div>
  </div>`;
}

export function ConfirmDialog({
  open,
  title = "Are you sure?",
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger,
  onConfirm,
  onCancel,
  children,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!open) {
      setBusy(false);
      setError(null);
    }
  }, [open]);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await (onConfirm && onConfirm());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return html`<${Dialog}
    open=${open}
    title=${title}
    size="sm"
    onClose=${busy ? null : onCancel}
    initialFocus=${danger ? ".js-cancel" : ".js-confirm"}
    footer=${html`
      <${Button} class="js-cancel" variant="secondary" disabled=${busy} onClick=${onCancel}>${cancelLabel}</${Button}>
      <${Button} class="js-confirm" variant=${danger ? "danger" : "primary"} loading=${busy} onClick=${run}>${confirmLabel}</${Button}>
    `}
  >
    ${message ? html`<p class="dialog-text">${message}</p>` : null}
    ${children}
    ${error ? html`<${Callout} kind="error" class="mt-12">${errorMessage(error)}</${Callout}>` : null}
  </${Dialog}>`;
}

const confirmStore = createStore([]);
let confirmSeq = 0;

export function confirm(options = {}) {
  return new Promise((resolve) => {
    confirmSeq += 1;
    confirmStore.set((queue) => [...queue, { ...options, id: confirmSeq, resolve }]);
  });
}

export function ConfirmHost() {
  const queue = useStore(confirmStore);
  const req = queue[0];
  const finish = (ok) => {
    if (!req) return;
    req.resolve(ok);
    confirmStore.set((q) => q.slice(1));
  };
  if (!req) return null;
  return html`<${ConfirmDialog}
    key=${req.id}
    open=${true}
    title=${req.title}
    message=${req.message}
    confirmLabel=${req.confirmLabel}
    cancelLabel=${req.cancelLabel}
    danger=${req.danger}
    onConfirm=${() => finish(true)}
    onCancel=${() => finish(false)}
  />`;
}

export function Drawer(props) {
  if (!props.open) return null;
  return html`<${Portal}><${DrawerPanel} ...${props} /></${Portal}>`;
}

function DrawerPanel({ title, onClose, children, footer, width = 480, class: cls }) {
  const panel = useRef(null);
  const titleId = useUid("drawer-title");
  useLayer(panel, { onClose, modal: true });
  return html`<div
    class="overlay drawer-overlay"
    onClick=${(e) => {
      if (e.target === e.currentTarget && onClose) onClose();
    }}
  >
    <aside
      ref=${panel}
      class=${cx("drawer", cls)}
      style=${`max-width:${typeof width === "number" ? `${width}px` : width}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby=${titleId}
      tabindex="-1"
    >
      <header class="drawer-head">
        <h2 class="drawer-title" id=${titleId}>${title}</h2>
        ${onClose ? html`<${IconButton} icon="x" label="Close" size="sm" onClick=${onClose} />` : null}
      </header>
      <div class="drawer-body">${children}</div>
      ${footer ? html`<footer class="drawer-foot">${footer}</footer>` : null}
    </aside>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ popover and menu
export function Popover(props) {
  if (!props.open) return null;
  return html`<${Portal}><${PopoverPanel} ...${props} /></${Portal}>`;
}

function PopoverPanel({ anchor, onClose, children, align = "start", side = "bottom", matchWidth, role, ariaLabel, class: cls }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const anchorEl = () => (anchor && typeof anchor === "object" && "current" in anchor ? anchor.current : anchor);
  const place = () => {
    const a = anchorEl();
    const p = ref.current;
    if (!a || !p) return;
    const r = a.getBoundingClientRect();
    const box = p.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    let top = side === "top" ? r.top - box.height - gap : r.bottom + gap;
    if (side !== "top" && top + box.height > window.innerHeight - margin && r.top - box.height - gap > margin) {
      top = r.top - box.height - gap;
    }
    if (side === "top" && top < margin) top = r.bottom + gap;
    let left = align === "end" ? r.right - box.width : r.left;
    left = Math.min(Math.max(margin, left), window.innerWidth - box.width - margin);
    setPos({ top: Math.max(margin, top), left, minWidth: matchWidth ? r.width : null });
  };
  useLayoutEffect(place, []);
  useLayer(ref, { onClose: () => onClose && onClose(true), modal: false });
  useEffect(() => {
    const onDown = (e) => {
      const p = ref.current;
      const a = anchorEl();
      if (p && !p.contains(e.target) && !(a && a.contains(e.target))) {
        onClose && onClose(false);
      }
    };
    const onResize = () => place();
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, []);
  // before it is measured the panel waits off-screen, not hidden: its items can take focus right away
  const style = pos
    ? `top:${pos.top}px;left:${pos.left}px;${pos.minWidth ? `min-width:${pos.minWidth}px;` : ""}`
    : "top:-10000px;left:-10000px;";
  return html`<div ref=${ref} class=${cx("popover", cls)} style=${style} role=${role} aria-label=${ariaLabel}>${children}</div>`;
}

export function Menu({ items = [], label = "More actions", icon: iconName = icon("ellipsis"), align = "end", trigger, size = "sm", variant = "ghost", title, class: cls, menuClass }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef(null);
  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus && anchor.current) {
      const el = anchor.current.querySelector("button, a, [tabindex]");
      if (el) el.focus({ preventScroll: true });
    }
  }, []);
  const triggerProps = {
    "aria-haspopup": "menu",
    "aria-expanded": open ? "true" : "false",
    onClick: () => setOpen((o) => !o),
  };
  return html`<span class=${cx("menu-anchor", cls)} ref=${anchor}>
      ${trigger
        ? trigger(triggerProps)
        : html`<${IconButton} icon=${iconName} label=${label} size=${size} variant=${variant} ...${triggerProps} />`}
    </span>
    <${Popover} open=${open} anchor=${anchor} onClose=${close} align=${align} class=${menuClass}>
      <${MenuList} items=${items} label=${title || label} onDone=${close} />
    </${Popover}>`;
}

function MenuList({ items, label, onDone }) {
  const ref = useRef(null);
  const entries = () => [...(ref.current ? ref.current.querySelectorAll("[role^='menuitem']:not([disabled])") : [])];
  useLayoutEffect(() => {
    const list = entries();
    const checked = list.find((el) => el.getAttribute("aria-checked") === "true");
    (checked || list[0] || ref.current)?.focus({ preventScroll: true });
  }, []);
  const onKeyDown = (e) => {
    const list = entries();
    const i = list.indexOf(document.activeElement);
    let next = null;
    if (e.key === "ArrowDown") next = list[(i + 1) % list.length];
    else if (e.key === "ArrowUp") next = list[(i - 1 + list.length) % list.length];
    else if (e.key === "Home") next = list[0];
    else if (e.key === "End") next = list[list.length - 1];
    else if (e.key === "Tab") {
      onDone(false);
      return;
    }
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  return html`<div class="menu" role="menu" aria-label=${label} ref=${ref} tabindex="-1" onKeyDown=${onKeyDown}>
    ${items.filter(Boolean).map((item, i) => {
      if (item.divider) return html`<div key=${`d${i}`} class="menu-sep" role="separator"></div>`;
      if (item.group) return html`<div key=${`g${i}`} class="menu-label" role="presentation">${item.group}</div>`;
      return html`<${MenuItem} key=${`i${i}`} item=${item} onDone=${onDone} />`;
    })}
  </div>`;
}

function MenuItem({ item, onDone }) {
  const radio = item.checked !== undefined;
  const content = html`
    ${radio
      ? html`<span class="menu-check">${item.checked ? html`<${Icon} name="check" size=${16} />` : null}</span>`
      : item.icon
        ? html`<${Icon} name=${item.icon} size=${16} />`
        : null}
    <span class="menu-item-text">
      <span class="menu-item-label">${item.label}</span>
      ${item.description ? html`<span class="menu-item-desc">${item.description}</span>` : null}
    </span>
    ${item.hint !== undefined && item.hint !== null ? html`<span class="menu-hint">${item.hint}</span>` : null}`;
  const classes = cx("menu-item", item.danger && "is-danger");
  const role = radio ? "menuitemradio" : "menuitem";
  if (item.href && !item.disabled) {
    return html`<a class=${classes} role=${role} href=${item.href} tabindex="-1" onClick=${() => onDone(false)}>${content}</a>`;
  }
  return html`<button
    type="button"
    class=${classes}
    role=${role}
    aria-checked=${radio ? (item.checked ? "true" : "false") : undefined}
    disabled=${item.disabled}
    tabindex="-1"
    onClick=${() => {
      onDone(true);
      if (item.onClick) item.onClick();
    }}
  >${content}</button>`;
}

// ------------------------------------------------------------------------------------------------ toasts
const toastStore = createStore([]);
let toastSeq = 0;
const TOAST_ICONS = { info: icon("info"), success: icon("circle-check"), warning: icon("triangle-alert"), error: icon("circle-x") };

export function dismissToast(id) {
  toastStore.set((list) => list.filter((t) => t.id !== id));
}

export function toast(message, { kind = "info", title, duration, action } = {}) {
  toastSeq += 1;
  const id = toastSeq;
  toastStore.set((list) => [...list.slice(-3), { id, message, kind, title, action }]);
  const ms = duration ?? (kind === "error" ? 8000 : 4500);
  if (ms > 0) window.setTimeout(() => dismissToast(id), ms);
  return id;
}
toast.success = (message, opts) => toast(message, { ...opts, kind: "success" });
toast.error = (message, opts) => toast(message, { ...opts, kind: "error" });
toast.warning = (message, opts) => toast(message, { ...opts, kind: "warning" });
toast.info = (message, opts) => toast(message, { ...opts, kind: "info" });

export function Toaster() {
  const list = useStore(toastStore);
  return html`<div class="toaster" role="region" aria-label="Notifications">
    ${list.map(
      (t) => html`<div key=${t.id} class=${cx("toast", `toast-${t.kind}`)} role=${t.kind === "error" ? "alert" : "status"}>
        <${Icon} name=${TOAST_ICONS[t.kind] || TOAST_ICONS.info} class="toast-icon" />
        <div class="toast-body">
          ${t.title ? html`<div class="toast-title">${t.title}</div>` : null}
          <div class=${t.title ? "toast-msg" : "toast-text"}>${t.message}</div>
          ${t.action
            ? html`<div class="toast-action">
                <${Button}
                  size="sm"
                  onClick=${() => {
                    dismissToast(t.id);
                    t.action.onClick && t.action.onClick();
                  }}
                >${t.action.label}</${Button}>
              </div>`
            : null}
        </div>
        <${IconButton} icon="x" label="Dismiss" size="sm" class="toast-close" onClick=${() => dismissToast(t.id)} />
      </div>`,
    )}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ tooltips
export function Tooltip({ text, side, children, class: cls }) {
  if (!text) return children;
  return html`<span class=${cx("tip-anchor", cls)} data-tip=${text} data-tip-side=${side}>${children}</span>`;
}

export function TooltipLayer() {
  const [tip, setTip] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    let timer = 0;
    let current = null;
    let lastHidden = 0;
    const find = (node) => {
      const el = node && node.closest ? node.closest("[data-tip]") : null;
      if (!el || !el.getAttribute("data-tip")) return null;
      const media = el.getAttribute("data-tip-media");
      if (media && !window.matchMedia(media).matches) return null;
      return el;
    };
    const hide = () => {
      window.clearTimeout(timer);
      if (current) {
        if (current.getAttribute("aria-describedby") === "va-tooltip") current.removeAttribute("aria-describedby");
        current = null;
        lastHidden = Date.now();
        setTip(null);
      }
    };
    const show = (el, delay, viaFocus) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!el.isConnected) return;
        if (current && current !== el && current.getAttribute("aria-describedby") === "va-tooltip") {
          current.removeAttribute("aria-describedby");
        }
        current = el;
        if (viaFocus && !el.hasAttribute("aria-describedby") && el.getAttribute("aria-label") !== el.getAttribute("data-tip")) {
          el.setAttribute("aria-describedby", "va-tooltip");
        }
        setTip({ el, text: el.getAttribute("data-tip"), side: el.getAttribute("data-tip-side") || "top" });
      }, delay);
    };
    const onOver = (e) => {
      const el = find(e.target);
      if (el === current) return;
      if (!el) {
        hide();
        return;
      }
      const warm = current || Date.now() - lastHidden < 500;
      show(el, warm ? 0 : 450, false);
    };
    const onOut = (e) => {
      if (!e.relatedTarget) hide();
    };
    const onFocus = (e) => {
      const el = find(e.target);
      if (el && e.target.matches && e.target.matches(":focus-visible")) show(el, 0, true);
    };
    const onKey = (e) => {
      if (e.key === "Escape") hide();
    };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("hashchange", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("hashchange", hide);
    };
  }, []);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!tip || !t) return;
    const r = tip.el.getBoundingClientRect();
    const box = t.getBoundingClientRect();
    const gap = 6;
    const margin = 6;
    let side = tip.side;
    const fits = {
      top: r.top - box.height - gap >= margin,
      bottom: r.bottom + box.height + gap <= window.innerHeight - margin,
      right: r.right + box.width + gap <= window.innerWidth - margin,
      left: r.left - box.width - gap >= margin,
    };
    const opposite = { top: "bottom", bottom: "top", left: "right", right: "left" };
    if (!fits[side] && fits[opposite[side]]) side = opposite[side];
    let top;
    let left;
    if (side === "top" || side === "bottom") {
      top = side === "top" ? r.top - box.height - gap : r.bottom + gap;
      left = r.left + r.width / 2 - box.width / 2;
    } else {
      left = side === "right" ? r.right + gap : r.left - box.width - gap;
      top = r.top + r.height / 2 - box.height / 2;
    }
    left = Math.min(Math.max(margin, left), window.innerWidth - box.width - margin);
    top = Math.min(Math.max(margin, top), window.innerHeight - box.height - margin);
    t.style.left = `${Math.round(left)}px`;
    t.style.top = `${Math.round(top)}px`;
    t.style.visibility = "visible";
  }, [tip]);
  if (!tip) return null;
  return html`<div ref=${ref} id="va-tooltip" class="tooltip" role="tooltip" style="left:0;top:0;visibility:hidden">${tip.text}</div>`;
}

// ------------------------------------------------------------------------------------------------ files, steps, code
function acceptList(accept) {
  return String(accept || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.startsWith("."));
}

export function FileDrop({ accept, onFile, label, hint, file, disabled, error, icon: iconName = icon("file-up"), id, class: cls }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const [localError, setLocalError] = useState(null);
  const fp = useFieldProps({ id, invalid: !!error });
  const exts = acceptList(accept);
  const choose = () => input.current && input.current.click();
  const take = (f) => {
    if (!f) return;
    if (exts.length && !exts.some((x) => f.name.toLowerCase().endsWith(x))) {
      setLocalError(`“${f.name}” is not a ${exts.join(" or ")} file.`);
      return;
    }
    setLocalError(null);
    if (onFile) onFile(f);
  };
  const hiddenInput = html`<input
    ref=${input}
    type="file"
    accept=${accept}
    hidden
    tabindex="-1"
    onChange=${(e) => {
      take(e.currentTarget.files && e.currentTarget.files[0]);
      e.currentTarget.value = "";
    }}
  />`;
  if (file) {
    return html`<div class=${cx("file-row", cls)}>
      <${Icon} name="file" size=${18} />
      <div class="file-info">
        <span class="file-name" data-tip=${file.name}>${file.name}</span>
        <span class="file-meta">${fmtBytes(file.size)}</span>
      </div>
      <${Button} size="sm" variant="ghost" disabled=${disabled} onClick=${choose}>Replace</${Button}>
      <${IconButton} icon="x" label="Remove the file" size="sm" disabled=${disabled} onClick=${() => onFile && onFile(null)} />
      ${hiddenInput}
    </div>`;
  }
  return html`<div class=${cls}>
    <button
      type="button"
      class=${cx("filedrop", over && "is-over", (error || localError) && "is-invalid")}
      id=${fp.id}
      aria-describedby=${fp["aria-describedby"]}
      disabled=${disabled}
      onClick=${choose}
      onDragEnter=${(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragOver=${(e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave=${(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOver(false);
      }}
      onDrop=${(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) take(e.dataTransfer && e.dataTransfer.files[0]);
      }}
    >
      <${Icon} name=${iconName} size=${22} class="filedrop-icon" />
      <span class="filedrop-label">${label || html`Drop a file here or <u>browse</u>`}</span>
      ${hint || exts.length ? html`<span class="filedrop-hint">${hint || exts.join(", ")}</span>` : null}
    </button>
    ${localError ? html`<p class="field-error mt-8"><${Icon} name="circle-alert" size=${13} /><span>${localError}</span></p>` : null}
    ${hiddenInput}
  </div>`;
}

export function Stepper({ steps = [], current = 0, onStep, class: cls }) {
  const items = steps.map((s) => (typeof s === "object" ? s : { label: String(s) }));
  const index = typeof current === "number" ? current : Math.max(0, items.findIndex((s) => s.id === current));
  return html`<ol class=${cx("stepper", cls)}>
    ${items.map((s, i) => {
      const state = i < index ? "done" : i === index ? "current" : "todo";
      const dot = html`<span class="step-dot">${state === "done" ? html`<${Icon} name="check" size=${12} />` : i + 1}</span>
        <span class="step-label">${s.label}</span>`;
      return html`<li key=${s.id || i} class=${cx("step", `is-${state}`)} aria-current=${state === "current" ? "step" : undefined}>
        ${onStep && state === "done" ? html`<button type="button" class="step-btn" onClick=${() => onStep(i)}>${dot}</button>` : dot}
      </li>`;
    })}
  </ol>`;
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function CopyButton({ text, label = "Copy", size = "sm", variant = "ghost", iconOnly = true, class: cls }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    const ok = await copyText(typeof text === "function" ? text() : String(text ?? ""));
    if (!ok) {
      toast("Could not copy to the clipboard.", { kind: "error" });
      return;
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  if (iconOnly) {
    return html`<${IconButton} icon=${copied ? "check" : "copy"} label=${copied ? "Copied" : label} size=${size} variant=${variant} class=${cls} onClick=${copy} />`;
  }
  return html`<${Button} icon=${copied ? "check" : "copy"} size=${size} variant=${variant} class=${cls} onClick=${copy}>${copied ? "Copied" : label}</${Button}>`;
}

export function Code({ children, copy = true, maxHeight, wrap, inline, class: cls }) {
  const text = Array.isArray(children) ? children.join("") : String(children ?? "");
  if (inline) {
    return html`<span class=${cx("inline-code", cls)}><code>${text}</code>${copy ? html`<${CopyButton} text=${text} />` : null}</span>`;
  }
  return html`<div class=${cx("code-block", cls)}>
    <pre class=${cx("code", wrap && "is-wrap")} style=${maxHeight ? `max-height:${maxHeight}px` : undefined}><code>${text}</code></pre>
    ${copy ? html`<${CopyButton} text=${text} class="code-copy" />` : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ sanitised HTML
const SAFE_TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td",
  "code", "pre", "strong", "em", "a", "br", "hr", "blockquote", "span", "div", "sup", "sub",
]);
const DROP_WITH_CONTENT = new Set([
  "script", "style", "template", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "noscript",
  "textarea", "select", "option", "button", "form", "input", "title", "head", "link", "meta", "base", "audio", "video",
  "canvas", "img", "picture", "source", "track", "map", "dialog",
]);
const RENAMED = { b: "strong", i: "em" };
const ALIGN = new Set(["left", "right", "center", "justify"]);

function safeHref(value) {
  const v = String(value || "").trim();
  if (v.startsWith("#")) return v;
  try {
    const url = new URL(v, "https://invalid.example/");
    if ((url.protocol === "http:" || url.protocol === "https:") && /^https?:\/\//i.test(v)) return url.href;
  } catch {
    return null;
  }
  return null;
}

function sanitizeNode(node) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1) return null;
  const tag = node.nodeName.toLowerCase();
  if (DROP_WITH_CONTENT.has(tag)) return null;
  const children = [...node.childNodes].map(sanitizeNode).filter((c) => c !== null && c !== "");
  const name = RENAMED[tag] || tag;
  if (!SAFE_TAGS.has(name)) return children.length ? children : null;
  const props = {};
  if (name === "a") {
    const target = safeHref(node.getAttribute("href"));
    if (!target) return children.length ? children : null;
    props.href = target;
    if (!target.startsWith("#")) {
      props.target = "_blank";
      props.rel = "noopener noreferrer";
    }
  }
  if (name === "td" || name === "th") {
    for (const attr of ["colspan", "rowspan"]) {
      const n = Number(node.getAttribute(attr));
      if (Number.isInteger(n) && n > 1 && n <= 100) props[attr] = n;
    }
  }
  const align = (node.getAttribute("align") || "").toLowerCase();
  if (ALIGN.has(align)) props.align = align;
  const element = h(name, props, children.length ? children : undefined);
  return name === "table" ? h("div", { class: "prose-table" }, element) : element;
}

const slug = (s) => String(s).toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/\s+/g, "-");

export function SafeHtml({ html: source, class: cls }) {
  const nodes = useMemo(() => {
    const doc = new DOMParser().parseFromString(String(source ?? ""), "text/html");
    return [...doc.body.childNodes].map(sanitizeNode).filter((c) => c !== null);
  }, [source]);
  const onClick = (e) => {
    const link = e.target.closest && e.target.closest("a[href^='#']");
    if (!link) return;
    // in-document links must not drive the app's hash router: scroll to the matching heading instead
    e.preventDefault();
    const wanted = slug(decodeURIComponent(link.getAttribute("href").slice(1)));
    const heading = [...e.currentTarget.querySelectorAll("h1, h2, h3, h4, h5, h6")].find((el) => slug(el.textContent) === wanted);
    if (heading) heading.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return h("div", { class: cx("prose", cls), onClick }, nodes);
}

// ------------------------------------------------------------------------------------------------ states
function errorDetails(error) {
  if (!error) return null;
  if (error instanceof ApiError) {
    const parts = [];
    if (error.status) parts.push(`HTTP ${error.status}`);
    if (error.url) parts.push(error.url);
    if (error.rawMessage && error.rawMessage !== error.message) parts.push(error.rawMessage);
    return parts.join("\n") || null;
  }
  if (typeof error === "object" && (error.details || error.trace)) return String(error.details || error.trace);
  if (error instanceof Error && error.stack) return error.stack;
  return null;
}

export function ErrorPanel({ error, onRetry, title = "Something went wrong", children, class: cls }) {
  if (!error) return null;
  const details = errorDetails(error);
  return html`<${Callout}
    kind="error"
    title=${title}
    class=${cls}
    actions=${onRetry ? html`<${Button} size="sm" icon="refresh-cw" onClick=${onRetry}>Try again</${Button}>` : null}
  >
    <p>${errorMessage(error)}</p>
    ${children}
    ${details
      ? html`<details class="details"><summary>Details</summary><pre class="code is-wrap">${details}</pre></details>`
      : null}
  </${Callout}>`;
}

export function Loading({ loading = true, label = "Loading…", children, minHeight, class: cls }) {
  const hasContent = children !== undefined && children !== null && children !== false && !(Array.isArray(children) && !children.length);
  if (hasContent) {
    return html`<div class=${cx("reloading-wrap", loading && "is-reloading", cls)} aria-busy=${loading ? "true" : "false"}>
      ${children}
      ${loading ? html`<span class="reloading-indicator"><${Spinner} size=${14} /></span>` : null}
    </div>`;
  }
  if (!loading) return null;
  return html`<div class=${cx("loading-block", cls)} style=${minHeight ? `min-height:${minHeight}px` : undefined}>
    <${Spinner} label=${label} />
  </div>`;
}

/** Catches render errors of its children and shows an ErrorPanel instead of a blank screen. */
export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  componentDidCatch(error) {
    this.setState({ error });
    // keep the failure visible to developers too
    console.error(error);
  }

  render() {
    if (this.state.error) {
      return html`<${ErrorPanel}
        title=${this.props.title || "This part of the page failed"}
        error=${this.state.error}
        onRetry=${() => this.setState({ error: null })}
      />`;
    }
    return this.props.children;
  }
}

// ------------------------------------------------------------------------------------------------ progressive disclosure
/**
 * Details{summary = "Details", open = false, meta, class, children}: a section that is CLOSED by default. Use it for
 * everything that is not needed to take the next step (explanations, secondary numbers, provenance, warnings detail).
 * InfoTip{text, label}: a small (i) icon next to a title that shows a one-sentence hint as a tooltip (also on focus
 * and to screen readers). Use it instead of a description paragraph.
 */
export function Details({ summary = "Details", open = false, meta, class: cls, children }) {
  return html`<details class=${cx("details", cls)} open=${open}>
    <summary class="details-summary">
      <${Icon} name="chevron-right" size=${14} class="details-chevron" />
      <span class="details-title">${summary}</span>
      ${meta ? html`<span class="details-meta">${meta}</span>` : null}
    </summary>
    <div class="details-body">${children}</div>
  </details>`;
}

export function InfoTip({ text, label = "More information" }) {
  return html`<span class="infotip" tabindex="0" role="note" aria-label=${`${label}: ${text}`} data-tip=${text}>
    <${Icon} name="info" size=${14} />
  </span>`;
}

// ------------------------------------------------------------------------------------------------ table columns
/**
 * ColumnsMenu{columns, shown: [keys], onChange(keys), label = "Columns"}: a small "Columns" menu that shows or hides
 * a table's optional columns (spec §10.7: at most 6 visible by default). `columns` are Table columns; only those
 * with a text label are listed. Pair it with visibleColumns(columns, shown, fixed) — `fixed` keys are always shown
 * (e.g. the name and the actions column). Example:
 *   const [shown, setShown] = useState(["name", "ops"]);
 *   <${ColumnsMenu} columns=${cols} shown=${shown} onChange=${setShown} />
 *   <${Table} columns=${visibleColumns(cols, shown, ["actions"])} … />
 */
export function visibleColumns(columns, shown, fixed = []) {
  const on = new Set([...(shown || []), ...fixed]);
  return columns.filter((c) => c && (on.has(c.key) || typeof c.label !== "string" || !c.label));
}

export function ColumnsMenu({ columns, shown, onChange, label = "Columns", fixed = [] }) {
  const on = new Set(shown || []);
  const options = columns.filter((c) => c && typeof c.label === "string" && c.label && !fixed.includes(c.key));
  const toggle = (key) => onChange(on.has(key) ? (shown || []).filter((k) => k !== key) : [...(shown || []), key]);
  return html`<${Menu}
    label=${label}
    title=${label}
    align="end"
    trigger=${(props) => html`<${Button} size="sm" variant="ghost" icon="columns-3" ...${props}>${label}</${Button}>`}
    items=${[
      ...options.map((c) => ({ label: c.label, checked: on.has(c.key), onClick: () => toggle(c.key) })),
      { divider: true },
      { label: "Show all", onClick: () => onChange(options.map((c) => c.key)) },
    ]}
  />`;
}
