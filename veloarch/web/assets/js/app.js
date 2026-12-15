/**
 * App shell: sidebar navigation (the current study's steps + the library), top bar (study switcher, data scope,
 * jobs, start over, theme), the route table (pages load on demand with import()) and the global overlays (study and data
 * dialogs, toasts, confirmations, tooltips).
 *
 * Exports
 *   App      the whole application (providers + shell)
 *   ROUTES   [{path, module, title, group, nav, step, dse, scope, redirect, component}]
 *            path       pattern as in router.matchRoute
 *            module     page module under ./pages/ (lazy import)
 *            component  an inline component instead of a module (used for /study/:id)
 *            redirect(params) → a canonical path (the query string is kept)
 *            nav        id of the highlighted sidebar item (library) — study pages use `step` instead
 *            step       a study step id (lib/study.js STEPS): the page belongs to the study in the address; the shell
 *                       loads that study first and shows "study not found" when the id is unknown, so a step page
 *                       always gets a valid useStudy().study
 *            dse        the page needs the exploration engine (AIrchitec): a "not installed" panel otherwise
 *            scope      the page shows exploration-engine data: the top bar shows the data scope menu (ScopeSelect)
 *   NAV      library items of the sidebar (primary: shown when the Library group is open; the others sit under
 *            "More"). The group is collapsed by default (localStorage "veloarch.libraryOpen"); the current page's
 *            entry is always visible.
 *
 * Pages are modules under ./pages/ whose default export is a component receiving
 *   {params, query, path, route}: params from the pattern (decoded), query = URLSearchParams, path = "/library/x".
 */
import { html, useEffect, useMemo, useRef, useState } from "./lib/preact.js";
import { matchRoute, navigate, useRoute } from "./lib/router.js";
import { AppProvider, ScenarioProvider, storage, useApp } from "./lib/store.js";
import { JobsIndicator, JobsProvider } from "./lib/jobs.js";
import {
  Button,
  Callout,
  ConfirmHost,
  EmptyState,
  ErrorBoundary,
  ErrorPanel,
  Icon,
  IconButton,
  Loading,
  PageHeader,
  Toaster,
  TooltipLayer,
  cx,
  icon,
} from "./lib/components.js";
import { NotInstalled, ScenarioDialogs, ScopeSelect } from "./lib/airchitec.js";
import { UnlockButton, UnlockHost, startOver, unlock, useSession, useSessionOnFocus } from "./lib/session.js";
import {
  STEPS,
  StepFooter,
  StudyDialogs,
  StudyMissing,
  StudyProvider,
  StudySwitch,
  firstOpenStep,
  reasonText,
  stepHref,
  stepState,
  useStudy,
} from "./lib/study.js";

const LIBRARY = "Library";
const LIBRARY_OPEN_KEY = "veloarch.libraryOpen";
const LIBRARY_MORE_KEY = "veloarch.libraryMore";
const RAIL_MEDIA = "(min-width: 720px) and (max-width: 1099px)";
const enc = encodeURIComponent;
const encRest = (rest) => String(rest || "").split("/").map(enc).join("/");

export const NAV = [
  { id: "models", label: "Models", icon: "boxes", href: "#/library/models", primary: true },
  { id: "hardware", label: "Hardware", icon: "cpu", href: "#/library/hardware", primary: true },
  { id: "usecases", label: "Use cases", icon: "target", href: "#/library/usecases", dse: true, primary: true },
  { id: "explorations", label: "Explorations", icon: "chart-scatter", href: "#/library/explorations", dse: true, primary: true },
  { id: "roofline", label: "Roofline", icon: "chart-spline", href: "#/library/roofline" },
  { id: "workloads", label: "Workloads", icon: "layers", href: "#/library/workloads", dse: true },
  { id: "cards", label: "IP cards", icon: "package", href: "#/library/cards", dse: true },
  { id: "across", label: "Across use cases", icon: "grid-3x3", href: "#/library/across", dse: true },
  { id: "space", label: "Design space", icon: "sliders-horizontal", href: "#/library/space", dse: true },
  { id: "calibration", label: "Calibration", icon: "gauge", href: "#/library/calibration", dse: true },
  { id: "reports", label: "Reports", icon: "file-text", href: "#/library/reports", dse: true },
];

// the library pages under "More" (the engine's internals: IP cards, design space, ...) open only after Unlock
const LOCKED_NAV = new Set(NAV.filter((it) => !it.primary).map((it) => it.id));

function LockedPage({ title }) {
  return html`<div class="page"><${EmptyState}
    icon="lock"
    title=${title ? `${title} is locked` : "Locked"}
    action=${html`<${UnlockButton} size="md" variant="primary" />`}
  /></div>`;
}

const BOTTOM_NAV = [
  { id: "guide", label: "Guide", icon: "book-open", href: "#/guide" },
  { id: "settings", label: "Settings", icon: "settings", href: "#/settings" },
];

const page = (file) => `./pages/${file}`;
const lib = (path, file, title, nav, extra = {}) => ({ path, module: page(file), title, group: LIBRARY, nav, ...extra });
const air = (path, file, title, nav) => lib(path, `dse/${file}`, title, nav, { dse: true, scope: true });
const step = (path, file, stepId, extra = {}) => {
  const s = STEPS.find((x) => x.id === stepId);
  return { path, module: page(`study/${file}`), title: s.label, step: stepId, ...extra };
};

/** /study/:id → the first step of the study that is not done yet. */
function StudyIndex({ params }) {
  const { study } = useStudy();
  const target = study && study.id === params.id ? firstOpenStep(study) : null;
  useEffect(() => {
    if (target) navigate(stepHref(study.id, target), { replace: true });
  }, [target]);
  return html`<${Loading} label="Opening the study…" />`;
}

export const ROUTES = [
  { path: "/", module: page("home.js"), title: "Studies", nav: "home" },

  // the study workflow
  { path: "/study/:id", component: StudyIndex, title: "Study", step: "index" },
  step("/study/:id/model", "model.js", "model"),
  step("/study/:id/hardware", "hardware.js", "hardware"),
  step("/study/:id/usecase", "usecase.js", "usecase", { dse: true }),
  step("/study/:id/explore", "explore.js", "explore", { dse: true }),
  // "Your IP" of step 4: the card wizard inside the study (back to the step afterwards)
  { path: "/study/:id/ip/new", module: page("dse/card_wizard.js"), title: "Your IP", step: "explore", dse: true },
  { path: "/study/:id/ip/:card/edit", module: page("dse/card_wizard.js"), title: "Your IP", step: "explore", dse: true },
  { path: "/study/:id/results", redirect: (p) => `/study/${enc(p.id)}/results/recommendation` },
  step("/study/:id/results/*view", "results.js", "results", { dse: true }),
  step("/study/:id/report", "report.js", "report"),

  // the library
  { path: "/library", redirect: () => "/library/models" },
  lib("/library/models", "models.js", "Models", "models"),
  lib("/library/models/:id", "models.js", "Model", "models"),
  lib("/library/hardware", "hardware.js", "Hardware", "hardware"),
  lib("/library/roofline", "roofline.js", "Roofline", "roofline"),
  air("/library/usecases", "usecases.js", "Use cases", "usecases"),
  air("/library/usecases/new", "uc_wizard.js", "New use case", "usecases"),
  air("/library/usecases/:uc/edit", "uc_wizard.js", "Edit use case", "usecases"),
  { path: "/library/usecases/:uc", redirect: (p) => `/library/usecases/${enc(p.uc)}/profile` },
  air("/library/usecases/:uc/:tab", "usecases.js", "Use case", "usecases"),
  air("/library/workloads", "data_workloads.js", "Workloads", "workloads"),
  air("/library/workloads/new", "workload_wizard.js", "New workload", "workloads"),
  air("/library/workloads/:id/edit", "workload_wizard.js", "Edit workload", "workloads"),
  air("/library/workloads/:id", "data_workloads.js", "Workload", "workloads"),
  air("/library/cards", "data_cards.js", "IP cards", "cards"),
  air("/library/cards/new", "card_wizard.js", "New IP card", "cards"),
  air("/library/cards/:id/edit", "card_wizard.js", "Edit IP card", "cards"),
  air("/library/cards/:id", "data_cards.js", "IP card", "cards"),
  air("/library/explorations", "explorations.js", "Explorations", "explorations"),
  { path: "/library/explorations/:uc", redirect: (p) => `/library/explorations/${enc(p.uc)}/recommendation` },
  air("/library/explorations/:uc/*view", "explorations.js", "Exploration", "explorations"),
  { path: "/library/across", redirect: () => "/library/across/overview" },
  air("/library/across/*tab", "across.js", "Across use cases", "across"),
  air("/library/space", "data_space.js", "Design space", "space"),
  air("/library/calibration", "data_calibration.js", "Calibration", "calibration"),
  air("/library/reports", "report.js", "Reports", "reports"),

  { path: "/guide", module: page("guide.js"), title: "Guide", nav: "guide" },
  { path: "/guide/:section", module: page("guide.js"), title: "Guide", nav: "guide" },
  { path: "/settings", module: page("settings.js"), title: "Settings", nav: "settings" },
  { path: "/dev/ui", module: page("dev_ui.js"), title: "Component gallery" },

  // addresses of earlier versions
  { path: "/overview", redirect: () => "/" },
  { path: "/models", redirect: () => "/library/models" },
  { path: "/models/:id", redirect: (p) => `/library/models/${enc(p.id)}` },
  { path: "/hardware", redirect: () => "/library/hardware" },
  { path: "/analysis", redirect: () => "/library/roofline" },
  { path: "/handover", redirect: () => "/library/models" },
  { path: "/handover/*rest", redirect: () => "/library/models" },
  { path: "/dse", redirect: () => "/library/usecases" },
  { path: "/dse/usecases", redirect: () => "/library/usecases" },
  { path: "/dse/usecases/*rest", redirect: (p) => `/library/usecases/${encRest(p.rest)}` },
  { path: "/dse/results", redirect: () => "/library/explorations" },
  { path: "/dse/results/*rest", redirect: (p) => `/library/explorations/${encRest(p.rest)}` },
  { path: "/dse/across", redirect: () => "/library/across" },
  { path: "/dse/across/*rest", redirect: (p) => `/library/across/${encRest(p.rest)}` },
  { path: "/dse/data", redirect: () => "/library/cards" },
  { path: "/dse/data/*rest", redirect: (p) => `/library/${encRest(p.rest)}` },
  { path: "/dse/report", redirect: () => "/library/reports" },
];

// ------------------------------------------------------------------------------------------------ page loading
const modules = new Map();

/** A plain explanation of why a page module could not be loaded (the technical text goes to the details). */
function loadFailure(module, error) {
  const broken = error instanceof SyntaxError;
  const failure = new Error(
    broken
      ? `The page's code has an error (${module.replace("./", "")}): ${error.message}`
      : "The page could not be downloaded from the server. Check that VeloArch is running, then try again.",
  );
  failure.details = (error && (error.stack || error.message)) || String(error);
  return failure;
}

function importPage(module, attempt) {
  const url = attempt ? `${module}?retry=${attempt}` : module;
  if (!modules.has(url)) {
    const p = import(url);
    modules.set(url, p);
    p.catch(() => modules.delete(url));
  }
  return modules.get(url);
}

function PageHost({ route, params, query, path }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ module: null, Comp: null, error: null });
  useEffect(() => {
    let alive = true;
    setState((s) => (s.module === route.module && s.Comp ? s : { module: route.module, Comp: null, error: null }));
    importPage(route.module, attempt).then(
      (m) => {
        if (!alive) return;
        if (typeof m.default !== "function") {
          setState({ module: route.module, Comp: null, error: new Error("The page module has no default export.") });
        } else {
          setState({ module: route.module, Comp: m.default, error: null });
        }
      },
      (error) => alive && setState({ module: route.module, Comp: null, error: loadFailure(route.module, error) }),
    );
    return () => {
      alive = false;
    };
  }, [route.module, attempt]);

  if (state.error) {
    return html`<${PageHeader} title=${route.title} />
      <${ErrorPanel} title="This page could not be loaded" error=${state.error} onRetry=${() => setAttempt((a) => a + 1)} />`;
  }
  if (!state.Comp || state.module !== route.module) return html`<${Loading} label="Loading the page…" />`;
  const Comp = state.Comp;
  // every page renders inside one element of its own: the page's root nodes then have a real DOM parent, which keeps
  // their order stable when parts of a page change type (the bundled Preact can misplace nodes of a page that returns
  // several roots directly under <main>, e.g. a step footer jumping above the header)
  return html`<${ErrorBoundary} key=${path} title="This page failed to display">
    <div class=${route.step ? "page step-page" : "page"}>
      <${Comp} params=${params} query=${query} path=${path} route=${route} />
    </div>
  </${ErrorBoundary}>`;
}

function NotFound() {
  return html`<${PageHeader} title="Page not found" />
    <${EmptyState}
      icon="compass"
      title="Nothing here"
      action=${html`<${Button} href="#/" variant="primary" icon="house">Your studies</${Button}>`}
    />`;
}

/** A study step that needs the exploration engine, on an installation without it. */
function StepNotInstalled({ route, study }) {
  const { info } = useApp();
  return html`<${PageHeader} title=${route.title} />
    <${NotInstalled} reason=${info && info.airchitec ? info.airchitec.reason : null} />
    <${StepFooter} study=${study} step=${route.step} />`;
}

/** Waits for the study of a step page; unknown ids show "study not found", failures an error with retry. */
function StudyGate({ route, params, children }) {
  const { study, studyLoading, studyError, refresh } = useStudy();
  if (study && study.id === params.id) return children;
  if (studyError && studyError.status === 404) return html`<${StudyMissing} />`;
  if (studyError) {
    return html`<${PageHeader} title=${route.title} />
      <${ErrorPanel} title="The study could not be loaded" error=${studyError} onRetry=${() => refresh()} />`;
  }
  return html`<${Loading} label=${studyLoading ? "Loading the study…" : "Opening the study…"} />`;
}

// ------------------------------------------------------------------------------------------------ sidebar
function NavItem({ item, active, disabledReason, onNavigate }) {
  if (disabledReason) {
    return html`<span class="nav-item is-disabled" aria-disabled="true" data-tip=${disabledReason} data-tip-side="right">
      <${Icon} name=${item.icon} /><span class="nav-label">${item.label}</span>
    </span>`;
  }
  return html`<a
    class="nav-item"
    href=${item.href}
    aria-current=${active ? "page" : undefined}
    data-tip=${item.label}
    data-tip-side="right"
    data-tip-media=${RAIL_MEDIA}
    onClick=${onNavigate}
  ><${Icon} name=${item.icon} /><span class="nav-label">${item.label}</span></a>`;
}

const STEP_STATE_TEXT = { done: "done", ready: "to do", blocked: "not available yet" };

function StepMark({ index, state, current }) {
  return html`<span class=${cx("step-mark", `is-${state || "ready"}`, current && "is-current")} aria-hidden="true">
    ${state === "done" && !current ? html`<${Icon} name="check" size=${12} strokeWidth=${2.5} />` : index + 1}
  </span>`;
}

function StudySteps({ activeStep, onNavigate }) {
  const { study, studies, studiesLoading } = useStudy();
  if (!study) {
    const has = studies && studies.length > 0;
    return html`<div class="nav-study-empty">
        <${Button}
          variant="secondary"
          size="sm"
          icon=${has ? "folder-open" : "plus"}
          href="#/"
          class="nav-study-start"
          title=${has ? "Open one of your studies" : "Start with a PyTorch model"}
          onClick=${onNavigate}
        >${has ? "Open a study" : "Start a study"}</${Button}>
      </div>
      ${STEPS.map(
        (s, i) => html`<span key=${s.id} class="nav-item nav-step is-disabled" aria-disabled="true" data-tip=${studiesLoading ? s.label : `${s.label}: open or start a study first`} data-tip-side="right">
          <${StepMark} index=${i} state="blocked" /><span class="nav-label">${s.label}</span>
        </span>`,
      )}`;
  }
  const reasons = study.blocked_reason || {};
  return STEPS.map((s, i) => {
    const state = stepState(study, s.id);
    const current = s.id === activeStep;
    const blocked = state === "blocked";
    const tip = blocked ? reasonText(reasons[s.id]) || `${s.label} is not available yet.` : `${i + 1}. ${s.label} · ${STEP_STATE_TEXT[state] || state}`;
    return html`<a
      key=${s.id}
      class=${cx("nav-item nav-step", blocked && "is-blocked", state === "done" && "is-done")}
      href=${stepHref(study.id, s.id)}
      aria-current=${current ? "step" : undefined}
      aria-label=${`Step ${i + 1}: ${s.label}, ${current ? "current step" : STEP_STATE_TEXT[state] || state}`}
      data-tip=${tip}
      data-tip-side="right"
      data-tip-media=${blocked ? undefined : RAIL_MEDIA}
      onClick=${onNavigate}
    ><${StepMark} index=${i} state=${state} current=${current} /><span class="nav-label">${s.label}</span></a>`;
  });
}

/** A collapsible sidebar row ("Library", "More") that remembers its state. */
function useRemembered(key) {
  const [open, setOpen] = useState(() => storage.get(key, "0") === "1");
  const toggle = () =>
    setOpen((o) => {
      storage.set(key, o ? "0" : "1");
      return !o;
    });
  return [open, toggle];
}

function NavToggle({ label, icon: iconName, open, onToggle, controls, sub }) {
  return html`<button
    type="button"
    class=${cx("nav-item nav-toggle", sub && "is-sub")}
    aria-expanded=${open ? "true" : "false"}
    aria-controls=${controls}
    data-tip=${label}
    data-tip-side="right"
    data-tip-media=${RAIL_MEDIA}
    onClick=${onToggle}
  ><${Icon} name=${iconName} /><span class="nav-label">${label}</span><${Icon} name="chevron-right" size=${14} class="nav-chevron" /></button>`;
}

/** The library: one "Library" row (collapsed by default); open: the main entries and a "More" row for the rest. */
function LibraryNav({ activeNav, airMissing, onNavigate }) {
  const [open, toggleOpen] = useRemembered(LIBRARY_OPEN_KEY);
  const [moreOpen, toggleMore] = useRemembered(LIBRARY_MORE_KEY);
  const { unlocked } = useSession();
  const more = moreOpen && unlocked;
  const onMore = async () => {
    if (unlocked) toggleMore();
    else if ((await unlock()) && !moreOpen) toggleMore();
  };
  const item = (it) => html`<${NavItem}
    key=${it.id}
    item=${it}
    active=${it.id === activeNav}
    onNavigate=${onNavigate}
    disabledReason=${it.dse && airMissing ? `${it.label}: exploration engine not installed` : null}
  />`;
  const primary = NAV.filter((it) => it.primary);
  const rest = NAV.filter((it) => !it.primary);
  const active = NAV.find((it) => it.id === activeNav);
  let body;
  if (!open) body = active && (active.primary || unlocked) ? item(active) : null;
  else {
    body = html`${primary.map(item)}
      <${NavToggle} label="More" icon=${unlocked ? "ellipsis" : "lock"} open=${more} onToggle=${onMore} controls="nav-library-more" sub />
      <div id="nav-library-more" class="nav-sub">
        ${more ? rest.map(item) : active && !active.primary && unlocked ? item(active) : null}
      </div>`;
  }
  return html`<div class="nav-group nav-library" role="group" aria-label="Library">
    <${NavToggle} label="Library" icon="library" open=${open} onToggle=${toggleOpen} controls="nav-library" />
    <div id="nav-library">${body}</div>
  </div>`;
}

function Sidebar({ activeNav, activeStep, onClose }) {
  const { info, ready, airAvailable } = useApp();
  const { study } = useStudy();
  const airMissing = ready && !airAvailable;
  const version = info ? `v${info.version}` : "";
  return html`<div class="sidebar-col"><aside class="sidebar" id="sidebar" aria-label="Main navigation">
    <a class="brand" href="#/" aria-label="VeloArch: your studies" onClick=${onClose}>
      <span class="brand-mark" aria-hidden="true">V</span>
      <span class="brand-text"><span class="brand-name">VeloArch</span><span class="brand-caption">RIGOLETTO · HUA</span></span>
    </a>
    <nav class="nav">
      <div role="group" aria-label="Home">
        <${NavItem} item=${{ id: "home", label: "Studies", icon: "house", href: "#/" }} active=${activeNav === "home"} onNavigate=${onClose} />
      </div>
      <div class="nav-group" role="group" aria-label="Study steps">
        <div class="nav-group-title">
          <span>Study</span>
          ${study ? html`<span class="nav-group-caption nav-study-name" title=${study.name}>${study.name}</span>` : null}
        </div>
        <${StudySteps} activeStep=${activeStep} onNavigate=${onClose} />
      </div>
      <${LibraryNav} activeNav=${activeNav} airMissing=${airMissing} onNavigate=${onClose} />
    </nav>
    <div class="nav-bottom">
      ${BOTTOM_NAV.map((item) => html`<${NavItem} key=${item.id} item=${item} active=${item.id === activeNav} onNavigate=${onClose} />`)}
    </div>
    <div class="sidebar-foot" data-tip=${info ? `VeloArch ${info.version}${info.commit ? ` (${info.commit})` : ""}` : undefined}>
      ${version || " "}
    </div>
  </aside></div>`;
}

// ------------------------------------------------------------------------------------------------ top bar
const THEME_CYCLE = { light: "dark", dark: "system", system: "light" };
const THEME_ICON = { light: icon("sun"), dark: icon("moon"), system: icon("sun-moon") };
const THEME_NAME = { light: "Light", dark: "Dark", system: "System" };

function ThemeToggle() {
  const { theme, setTheme } = useApp();
  const next = THEME_CYCLE[theme] || "light";
  return html`<${IconButton}
    icon=${THEME_ICON[theme] || THEME_ICON.system}
    label=${`Theme: ${THEME_NAME[theme]}. Switch to ${THEME_NAME[next]}`}
    tipSide="bottom"
    onClick=${() => setTheme(next)}
  />`;
}

function StartOver() {
  const { workspace } = useSession();
  if (workspace !== "private") return null;
  return html`<${IconButton} icon="rotate-ccw" label="Start over" tipSide="bottom" onClick=${startOver} />`;
}

function TopBar({ route, onMenu, navOpen }) {
  // on a study step the switcher already names the study: the title shows the step number ("1/6") instead of a crumb
  const stepIndex = route && route.step ? STEPS.findIndex((s) => s.id === route.step) : -1;
  const crumb = route && stepIndex < 0 ? route.group : null;
  const crumbHref = route && route.group === LIBRARY ? "#/library/models" : null;
  return html`<header class="topbar">
    <${IconButton}
      icon="menu"
      label="Open the navigation"
      class="menu-button"
      aria-controls="sidebar"
      aria-expanded=${navOpen ? "true" : "false"}
      onClick=${onMenu}
    />
    <div class="topbar-title">
      ${crumb
        ? html`${crumbHref ? html`<a class="topbar-crumb" href=${crumbHref}>${crumb}</a>` : html`<span class="topbar-crumb">${crumb}</span>`}<${Icon} name="chevron-right" size=${14} class="topbar-sep" />`
        : null}
      ${stepIndex >= 0 ? html`<span class="topbar-crumb topbar-stepno">${stepIndex + 1}/${STEPS.length}</span>` : null}
      <span class="topbar-page">${route ? route.title : "Page not found"}</span>
    </div>
    <div class="topbar-actions">
      ${route && route.scope ? html`<${ScopeSelect} />` : null}
      <${StudySwitch} />
      <${JobsIndicator} />
      <${StartOver} />
      <${ThemeToggle} />
    </div>
  </header>`;
}

function ServerBanner() {
  const { infoError, refreshInfo } = useApp();
  const [retrying, setRetrying] = useState(false);
  if (!infoError) return null;
  return html`<${Callout}
    kind="error"
    title="The VeloArch server is not answering"
    class="mb-24"
    actions=${html`<${Button}
      size="sm"
      icon="refresh-cw"
      loading=${retrying}
      onClick=${async () => {
        setRetrying(true);
        await refreshInfo();
        setRetrying(false);
      }}
    >Try again</${Button}>`}
  >${infoError.message}</${Callout}>`;
}

// ------------------------------------------------------------------------------------------------ shell
function Shell() {
  const route = useRoute();
  const { ready, airAvailable, info } = useApp();
  const { study } = useStudy();
  const [navOpen, setNavOpen] = useState(false);
  const main = useRef(null);
  const lastPath = useRef(route.path);
  useSessionOnFocus();
  const session = useSession();
  const match = useMemo(() => matchRoute(ROUTES, route.parts), [route.path]);
  const redirect = match && match.route.redirect ? match.route.redirect(match.params) : null;

  useEffect(() => {
    if (!redirect) return;
    const qs = route.query.toString().replace(/%2C/gi, ",");
    navigate(redirect + (qs ? `?${qs}` : ""), { replace: true });
  }, [redirect]);

  useEffect(() => {
    if (lastPath.current === route.path) return;
    lastPath.current = route.path;
    setNavOpen(false);
    window.scrollTo(0, 0);
    if (main.current) main.current.focus({ preventScroll: true });
  }, [route.path]);

  useEffect(() => {
    if (!navOpen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setNavOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const first = document.querySelector("#sidebar .nav-item");
    if (first) first.focus({ preventScroll: true });
    return () => document.removeEventListener("keydown", onKey);
  }, [navOpen]);

  const current = match && !match.route.redirect ? match.route : null;
  let content;
  if (redirect) content = null;
  else if (!current) content = html`<${NotFound} />`;
  else if (!current.step && LOCKED_NAV.has(current.nav) && !session.unlocked) content = html`<${LockedPage} title=${current.title} />`;
  else if (current.step) {
    let inner;
    if (current.component) inner = html`<${current.component} params=${match.params} query=${route.query} path=${route.path} route=${current} />`;
    else if (current.dse && !ready) inner = html`<${Loading} label="Loading…" />`;
    else if (current.dse && !airAvailable) inner = html`<div class="page step-page"><${StepNotInstalled} route=${current} study=${study} /></div>`;
    else inner = html`<${PageHost} key=${current.module} route=${current} params=${match.params} query=${route.query} path=${route.path} />`;
    content = html`<${StudyGate} route=${current} params=${match.params}>${inner}</${StudyGate}>`;
  } else if (current.dse && !ready) content = html`<${Loading} label="Loading…" />`;
  else if (current.dse && !airAvailable) {
    content = html`<${PageHeader} title=${current.title} />
      <${NotInstalled} reason=${info && info.airchitec ? info.airchitec.reason : null} />`;
  } else {
    // keyed by module: a retry after a failed download applies to that page only
    content = html`<${PageHost} key=${current.module} route=${current} params=${match.params} query=${route.query} path=${route.path} />`;
  }

  return html`<div class=${cx("app", navOpen && "nav-open")}>
    <a
      class="skip-link"
      href="#/"
      onClick=${(e) => {
        e.preventDefault();
        if (main.current) main.current.focus();
      }}
    >Skip to the content</a>
    <${Sidebar} activeNav=${current && current.nav} activeStep=${current && current.step} onClose=${() => setNavOpen(false)} />
    <div class="sidebar-backdrop" onClick=${() => setNavOpen(false)}></div>
    <div class="main-col">
      <${TopBar} route=${current} navOpen=${navOpen} onMenu=${() => setNavOpen(true)} />
      <main id="main" class=${cx("content", current && current.step && "content-step")} ref=${main} tabindex="-1">
        <${ServerBanner} />
        ${content}
      </main>
    </div>
    <${StudyDialogs} />
    <${ScenarioDialogs} />
    <${ConfirmHost} />
    <${UnlockHost} />
    <${Toaster} />
    <${TooltipLayer} />
  </div>`;
}

export function App() {
  return html`<${AppProvider}>
    <${ScenarioProvider}>
      <${StudyProvider}>
        <${JobsProvider}>
          <${Shell} />
        </${JobsProvider}>
      </${StudyProvider}>
    </${ScenarioProvider}>
  </${AppProvider}>`;
}
