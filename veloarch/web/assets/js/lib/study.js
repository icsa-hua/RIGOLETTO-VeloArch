/**
 * Studies: a study takes ONE model from analysis to an architecture recommendation for ONE use case (spec §8, §9).
 * This module holds the current study, the six workflow steps and the shared study UI.
 *
 *   import { useStudy, StudyProvider, StepFooter, stepHref, STEPS } from "../lib/study.js";
 *   (pages under pages/study/ import "../../lib/study.js")
 *
 * Exports
 *   STEPS                      [{id, label, icon}] in workflow order: model, hardware, usecase, explore, results, report
 *   stepHref(studyId, stepId)  "#/study/<id>/<step>" (stepId "results" opens the recommendation)
 *   firstOpenStep(study)       id of the first step that is not done yet (where /study/<id> lands)
 *   stepState(study, stepId)   "done" | "ready" | "blocked" for display: results and report count as done once the
 *                              study's exploration is done (they are then complete, there is nothing left to do)
 *   studyProgress(study)       {done, total} for "3 of 6" texts
 *   reasonText(text)           a blocked reason (study.blocked_reason[step]) in the product's words
 *   useStudy() → {
 *     studies            study summaries (GET /api/studies, most recently changed first); [] while loading or on failure
 *     studiesLoading     true until the first list arrived;  studiesError  the list's error or null
 *     study              the current study (full record of GET /api/studies/{id}) or null
 *     studyId            id of the current study: from the address (/study/:id/…) or the last opened one
 *                        (localStorage "veloarch.study")
 *     studyLoading, studyError (err.status 404 = unknown id)
 *     setStudyId(id)     make another study current (null: none)
 *     refresh()          → Promise<study|null>: reloads the current study and the list
 *     reloadList()       → Promise: reloads the list only
 *     create({name, model_id}) → Promise<study>: POST /api/studies; the new study becomes current
 *     update(patch, id = studyId) → Promise<study>: PATCH /api/studies/{id}
 *     remove(id)         → Promise: DELETE /api/studies/{id}?confirm=true (also deletes its exploration data)
 *     scenario           the current study's exploration-engine data set (study.scenario) or null
 *     openNewStudy({name, model_id}?) → Promise<study|null>: the "New study" dialog; navigates to step 1 on create
 *     openRename(study)  → Promise<study|null>: the rename dialog
 *     confirmDelete(study) → Promise<boolean>: asks, deletes, toasts
 *   }
 *   While the current study has an attach or an exploration running, it is re-read every 4 s (the sidebar's step
 *   marks follow). When the current study changes — and whenever a study page is shown — the global data scope
 *   (ScenarioCtx scenario) is set to study.scenario, so useAirData()/useScenarioWrite() on study pages read and
 *   write the study's own data.
 *
 * Components
 *   StudyProvider                  provides the context (inside ScenarioProvider; mounted once by app.js)
 *   StepFooter{study, step, next, back}   the sticky bar at the end of every step page: "← Back" (previous step;
 *       home on step 1) and the primary "Continue to <next step> →"; while the next step is blocked the button is
 *       disabled and the reason (study.blocked_reason) is its tooltip and a short muted note (spec §10.9: no other
 *       status text in the footer).
 *       next: {label, onClick, href, disabled, reason, loading, force} overrides the button (force: enabled even when
 *             the server says the next step is blocked); next = false hides it
 *       back: {label, href} overrides the back link; back = false hides it
 *       children: ignored since the declutter pass (status belongs on the page, not in the footer)
 *   StepStrip{study | steps, size: "sm"|"md", labels}   six small segments: filled = done, outlined = to do,
 *       faint = not available yet (tooltip per segment)
 *   StudySwitch                    top-bar menu: current study (+ use case), recent studies with progress,
 *                                  "New study…", "All studies"
 *   StudyDialogs                   New study / rename dialogs (mounted once by app.js)
 *   StudyMissing                   EmptyState for an unknown study id (links home)
 *   STUDY_KEY                      localStorage key of the last opened study
 */
import { createContext, html, useCallback, useContext, useEffect, useMemo, useRef, useState } from "./preact.js";
import { errorMessage, velo } from "./api.js";
import { navigate, parseHash, useRoute } from "./router.js";
import { BASE_SCENARIO, storage, useApp, useScenario } from "./store.js";
import { fmtFlops, fmtShape } from "./format.js";
import {
  Button,
  Callout,
  Dialog,
  EmptyState,
  Field,
  Icon,
  Input,
  Menu,
  PageHeader,
  Select,
  confirm,
  cx,
  toast,
} from "./components.js";

export const STUDY_KEY = "veloarch.study";
const POLL_MS = 4000;
const enc = encodeURIComponent;

export const STEPS = [
  { id: "model", label: "Model", icon: "boxes" },
  { id: "hardware", label: "Hardware", icon: "cpu" },
  { id: "usecase", label: "Use case", icon: "target" },
  { id: "explore", label: "Exploration", icon: "play" },
  { id: "results", label: "Results", icon: "chart-scatter" },
  { id: "report", label: "Report", icon: "file-text" },
];

export const stepHref = (studyId, stepId = "model") => `#/study/${enc(studyId)}/${stepId}`;

export function stepState(study, stepId) {
  const steps = (study && study.steps) || {};
  const state = steps[stepId] || (stepId === "model" ? "ready" : "blocked");
  if ((stepId === "results" || stepId === "report") && state === "ready" && steps.explore === "done") return "done";
  return state;
}

/**
 * A blocked-step reason from the server in the product's words (a safety net for older server texts that speak of
 * "hand-overs" or "manual" models).
 */
export function reasonText(text) {
  return String(text || "")
    .replace(/\bA manual model\b/g, "A model entered by hand")
    .replace(/\bmanual model\b/g, "model entered by hand")
    .replace(/\bhand-overs need\b/gi, "attaching it to a use case needs")
    .replace(/\bhand-overs?\b/gi, "attaching to a use case");
}

export function firstOpenStep(study) {
  const steps = (study && study.steps) || {};
  const open = STEPS.find((s) => steps[s.id] !== "done");
  return open ? open.id : "report";
}

export function studyProgress(study) {
  return { done: STEPS.filter((s) => stepState(study, s.id) === "done").length, total: STEPS.length };
}

const StudyCtx = createContext(null);
export const useStudy = () => useContext(StudyCtx);

function studyIdFromRoute(parts) {
  return parts[0] === "study" && parts[1] ? parts[1] : null;
}

const running = (study) => {
  if (!study) return false;
  const attach = study.attach && study.attach.status;
  const explore = study.exploration && study.exploration.status;
  return attach === "running" || explore === "running" || explore === "queued";
};

// ------------------------------------------------------------------------------------------------ provider
export function StudyProvider({ children }) {
  const route = useRoute();
  const sc = useScenario();
  const routeId = studyIdFromRoute(route.parts);
  const [storedId, setStoredId] = useState(() => storage.get(STUDY_KEY, null));
  const studyId = routeId || storedId || null;

  const [list, setList] = useState({ studies: [], loading: true, error: null });
  const [current, setCurrent] = useState({ id: null, study: null, loading: false, error: null });
  const [dialog, setDialog] = useState(null);
  const seq = useRef(0);

  const remember = useCallback((id) => {
    if (id) storage.set(STUDY_KEY, id);
    else storage.remove(STUDY_KEY);
    setStoredId(id || null);
  }, []);

  const reloadList = useCallback(async () => {
    try {
      const studies = await velo.get("/api/studies");
      setList({ studies: Array.isArray(studies) ? studies : [], loading: false, error: null });
    } catch (err) {
      setList((l) => ({ studies: l.studies, loading: false, error: err }));
    }
  }, []);

  const load = useCallback(
    async (id, { quiet = false } = {}) => {
      if (!id) {
        setCurrent({ id: null, study: null, loading: false, error: null });
        return null;
      }
      const mine = ++seq.current;
      if (!quiet) setCurrent((c) => ({ id, study: c.id === id ? c.study : null, loading: true, error: null }));
      try {
        const study = await velo.get(`/api/studies/${enc(id)}`);
        if (mine === seq.current) setCurrent({ id, study, loading: false, error: null });
        return study;
      } catch (err) {
        if (mine !== seq.current) return null;
        if (err.status === 404 && id === storage.get(STUDY_KEY, null) && id !== studyIdFromRoute(parseHash().parts)) {
          // the last opened study was deleted elsewhere: forget it quietly
          remember(null);
          setCurrent({ id: null, study: null, loading: false, error: null });
          return null;
        }
        setCurrent((c) => ({ id, study: quiet && c.id === id ? c.study : null, loading: false, error: err }));
        return null;
      }
    },
    [remember],
  );

  useEffect(() => {
    reloadList();
  }, [reloadList]);

  useEffect(() => {
    load(studyId);
  }, [studyId, load]);

  // a study opened through its address becomes the last opened one
  const study = current.study && current.study.id === studyId ? current.study : null;
  useEffect(() => {
    if (routeId && study && study.id === routeId && storedId !== routeId) remember(routeId);
  }, [routeId, study && study.id]);

  // keep the current study fresh while it attaches its model or explores
  const busy = running(study);
  useEffect(() => {
    if (!busy || !studyId) return undefined;
    const timer = window.setInterval(() => {
      load(studyId, { quiet: true }).then((s) => {
        if (s && !running(s)) reloadList();
      });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, studyId, load, reloadList]);

  // the data scope follows the study: on a study page always, elsewhere when the current study changes
  const synced = useRef(null);
  const setScenario = sc && sc.setScenario;
  const available = !!(sc && sc.available);
  useEffect(() => {
    if (!available || !study || !study.scenario || !setScenario) return;
    const changed = synced.current !== study.id;
    if (routeId || changed) {
      synced.current = study.id;
      if (sc.scenario !== study.scenario) setScenario(study.scenario);
    }
  }, [available, study && study.id, study && study.scenario, routeId, route.path]);

  const refresh = useCallback(async () => {
    const [s] = await Promise.all([load(studyId, { quiet: true }), reloadList()]);
    return s;
  }, [studyId, load, reloadList]);

  const setStudyId = useCallback((id) => remember(id), [remember]);

  const create = useCallback(
    async ({ name, model_id } = {}) => {
      const body = { name };
      if (model_id) body.model_id = model_id;
      const made = await velo.post("/api/studies", body);
      remember(made.id);
      seq.current += 1;
      setCurrent({ id: made.id, study: made, loading: false, error: null });
      reloadList();
      return made;
    },
    [remember, reloadList],
  );

  const update = useCallback(
    async (patch, id = studyId) => {
      const next = await velo.patch(`/api/studies/${enc(id)}`, patch);
      if (id === studyId) {
        seq.current += 1;
        setCurrent({ id, study: next, loading: false, error: null });
      }
      reloadList();
      return next;
    },
    [studyId, reloadList],
  );

  const remove = useCallback(
    async (id) => {
      await velo.del(`/api/studies/${enc(id)}`, { query: { confirm: true } });
      if (id === storedId) remember(null);
      if (id === studyId) {
        setCurrent({ id: null, study: null, loading: false, error: null });
        if (sc && sc.setScenario) sc.setScenario(BASE_SCENARIO);
      }
      if (sc && sc.bump) sc.bump();
      await reloadList();
    },
    [storedId, studyId, remember, reloadList, sc],
  );

  const openDialog = useCallback((type, extra = {}) => new Promise((resolve) => setDialog({ type, resolve, ...extra })), []);
  const closeDialog = useCallback((result = null) => {
    setDialog((d) => {
      if (d && d.resolve) d.resolve(result);
      return null;
    });
  }, []);
  const openNewStudy = useCallback((preset = {}) => openDialog("new", { preset }), [openDialog]);
  const openRename = useCallback((target) => openDialog("rename", { target }), [openDialog]);

  const confirmDelete = useCallback(
    async (target) => {
      const ok = await confirm({
        title: `Delete the study “${target.name}”?`,
        message: "Its package and explorations are deleted too. The model stays in the library.",
        confirmLabel: "Delete study",
        danger: true,
      });
      if (!ok) return false;
      try {
        await remove(target.id);
        toast.success(`Study “${target.name}” deleted.`);
        return true;
      } catch (err) {
        toast(errorMessage(err), { kind: "error", title: "The study was not deleted" });
        return false;
      }
    },
    [remove],
  );

  const value = useMemo(
    () => ({
      studies: list.studies,
      studiesLoading: list.loading,
      studiesError: list.error,
      study,
      studyId,
      studyLoading: current.loading && current.id === studyId,
      studyError: current.id === studyId ? current.error : null,
      setStudyId,
      refresh,
      reloadList,
      create,
      update,
      remove,
      scenario: (study && study.scenario) || null,
      openNewStudy,
      openRename,
      confirmDelete,
      dialog,
      closeDialog,
    }),
    [list, study, studyId, current, setStudyId, refresh, reloadList, create, update, remove, openNewStudy, openRename, confirmDelete, dialog, closeDialog],
  );
  return html`<${StudyCtx.Provider} value=${value}>${children}</${StudyCtx.Provider}>`;
}

// ------------------------------------------------------------------------------------------------ step footer
export function StepFooter({ study: studyProp, step, next, back, class: cls }) {
  const ctx = useStudy();
  const study = studyProp || (ctx && ctx.study);
  const index = STEPS.findIndex((s) => s.id === step);
  const prevStep = index > 0 ? STEPS[index - 1] : null;
  const nextStep = index >= 0 && index < STEPS.length - 1 ? STEPS[index + 1] : null;
  const id = study && study.id;

  let backEl = null;
  if (back !== false) {
    const href = (back && back.href) || (prevStep && id ? stepHref(id, prevStep.id) : "#/");
    const label = (back && back.label) || (prevStep ? "Back" : "Studies");
    backEl = html`<${Button} variant="ghost" icon="arrow-left" href=${href} title=${prevStep ? `Back to ${prevStep.label.toLowerCase()}` : "Back to your studies"}>${label}</${Button}>`;
  }

  let nextEl = null;
  let note = null;
  if (next !== false) {
    const opts = next || {};
    const serverBlocked = !!(nextStep && study && !opts.force && stepState(study, nextStep.id) === "blocked");
    const disabled = !!opts.disabled || serverBlocked;
    const reason = opts.reason || (serverBlocked ? reasonText((study.blocked_reason || {})[nextStep.id]) || `${nextStep.label} is not available yet.` : null);
    if (disabled && reason) note = html`<span class="step-footer-reason" title=${reason}><${Icon} name="info" size=${14} /><span class="truncate">${reason}</span></span>`;
    const label = opts.label || (nextStep ? `Continue to ${nextStep.label.toLowerCase()}` : "Back to your studies");
    const href = opts.onClick ? undefined : opts.href || (nextStep && id ? stepHref(id, nextStep.id) : "#/");
    nextEl = html`<${Button}
      variant="primary"
      iconRight="arrow-right"
      href=${disabled ? undefined : href}
      onClick=${disabled ? undefined : opts.onClick}
      disabled=${disabled}
      loading=${!!opts.loading}
      title=${disabled && reason ? reason : undefined}
    >${label}</${Button}>`;
  }

  return html`<div class=${cx("step-footer", cls)} role="navigation" aria-label="Study steps">
    <div class="step-footer-inner">
      <div class="step-footer-start">${backEl}</div>
      <div class="step-footer-note">${note}</div>
      <div class="step-footer-end">
        ${nextEl}
      </div>
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ progress strip
const STATE_WORD = { done: "done", ready: "to do", blocked: "not available yet" };

export function StepStrip({ study, steps, size = "md", labels = false, class: cls }) {
  const source = study || { steps: steps || {} };
  const { done, total } = studyProgress(source);
  return html`<span class=${cx("step-strip", `step-strip-${size}`, cls)} role="img" aria-label=${`${done} of ${total} steps done`}>
    <span class="step-strip-segs">
      ${STEPS.map((s) => {
        const state = stepState(source, s.id);
        return html`<span key=${s.id} class=${cx("step-seg", `is-${state}`)} data-tip=${`${s.label}: ${STATE_WORD[state] || state}`}></span>`;
      })}
    </span>
    ${labels ? html`<span class="step-strip-text">${done} of ${total}</span>` : null}
  </span>`;
}

// ------------------------------------------------------------------------------------------------ top-bar switcher
const MAX_MENU_STUDIES = 8;

export function StudySwitch() {
  const ctx = useStudy();
  const route = useRoute();
  if (!ctx) return null;
  const { study, studies, studyId, openNewStudy, studiesError, reloadList } = ctx;
  const onStepPage = studyIdFromRoute(route.parts) && route.parts[2];
  const recent = studies.slice(0, MAX_MENU_STUDIES);
  if (study && !recent.some((s) => s.id === study.id)) recent.unshift(study);
  // on a step page the other study opens at the same step when that step is available there, else where it stands
  const open = (s) => {
    if (onStepPage && route.parts[1] === s.id) return;
    const stepId = onStepPage && STEPS.some((x) => x.id === route.parts[2]) ? route.parts[2] : null;
    navigate(stepId && stepState(s, stepId) !== "blocked" ? stepHref(s.id, stepId) : `/study/${enc(s.id)}`);
  };
  const items = [
    ...(studiesError
      ? [
          { label: "The studies could not be loaded", description: studiesError.message, icon: "triangle-alert", disabled: true },
          { label: "Try again", icon: "refresh-cw", onClick: () => reloadList() },
          { divider: true },
        ]
      : []),
    ...(recent.length ? [{ group: "Studies" }] : []),
    ...recent.map((s) => {
      const p = studyProgress(s);
      return {
        label: s.name,
        description: [s.model_name || "No model yet", s.use_case_name || s.use_case].filter(Boolean).join(" · "),
        hint: `${p.done}/${p.total}`,
        checked: s.id === studyId,
        onClick: () => open(s),
      };
    }),
    ...(recent.length ? [{ divider: true }] : []),
    { label: "New study…", icon: "plus", onClick: () => openNewStudy() },
    { label: "All studies", icon: "list", href: "#/" },
  ];
  const useCase = study && (study.use_case_name || study.use_case);
  const label = study ? study.name : "Studies";
  return html`<${Menu}
    items=${items}
    title="Studies"
    align="end"
    menuClass="study-menu"
    trigger=${(props) => html`<${Button}
      variant="secondary"
      size="sm"
      class="study-btn"
      icon="flask-conical"
      iconRight="chevron-down"
      title=${study ? `Study: ${study.name}${useCase ? ` · ${useCase}` : ""}` : "Open or start a study"}
      ariaLabel=${study ? `Current study: ${study.name}${useCase ? `, use case ${useCase}` : ""}. Switch study` : "Open or start a study"}
      ...${props}
    ><span class="study-btn-name">${label}</span></${Button}>`}
  />`;
}

// ------------------------------------------------------------------------------------------------ dialogs
export function StudyDialogs() {
  const ctx = useStudy();
  if (!ctx || !ctx.dialog) return null;
  const { dialog } = ctx;
  if (dialog.type === "new") return html`<${NewStudyDialog} preset=${dialog.preset || {}} />`;
  if (dialog.type === "rename") return html`<${RenameStudyDialog} target=${dialog.target} />`;
  return null;
}

function nameProblem(name) {
  if (!name) return "Enter a name.";
  if (name.length > 80) return "Use at most 80 characters.";
  return null;
}

function modelOptionLabel(m) {
  const bits = [m.name];
  if (m.input_shape) bits.push(fmtShape(m.input_shape));
  else if (m.kind === "manual") bits.push("entered by hand");
  return bits.join(" · ");
}

function NewStudyDialog({ preset }) {
  const { create, closeDialog, studies } = useStudy();
  const { airAvailable } = useApp();
  const [models, setModels] = useState(null);
  const [modelsError, setModelsError] = useState(null);
  const [modelId, setModelId] = useState(preset.model_id || "");
  const [name, setName] = useState(preset.name || "");
  const [named, setNamed] = useState(!!preset.name);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    velo
      .get("/api/models")
      .then((list) => alive && setModels(Array.isArray(list) ? list : []))
      .catch((err) => alive && setModelsError(err));
    return () => {
      alive = false;
    };
  }, []);

  // the name follows the chosen model until the user types one
  const chosen = models && models.find((m) => m.id === modelId);
  useEffect(() => {
    if (named) return;
    if (chosen) setName(uniqueName(chosen.name, studies));
    else if (!modelId) setName(uniqueName("New study", studies));
  }, [modelId, models]);

  const problem = nameProblem(name.trim());
  const go = async () => {
    setTouched(true);
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      const made = await create({ name: name.trim(), model_id: modelId || null });
      closeDialog(made);
      navigate(stepHref(made.id, "model"));
      toast.success(`Study “${made.name}” created.`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  const options = [
    { value: "", label: "Choose in step 1" },
    ...(models || []).map((m) => ({ value: m.id, label: modelOptionLabel(m) })),
  ];
  return html`<${Dialog}
    open=${true}
    title="New study"
    onClose=${() => closeDialog(null)}
    footer=${html`
      <${Button} variant="secondary" onClick=${() => closeDialog(null)}>Cancel</${Button}>
      <${Button} variant="primary" loading=${busy} onClick=${go}>Create study</${Button}>
    `}
  >
    <form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); go(); }}>
      <${Field} label="Model" hint=${models && !models.length ? "No models yet: add one in step 1." : null}>
        <${Select} value=${modelId} onChange=${setModelId} options=${options} disabled=${!models} />
      </${Field}>
      ${modelsError ? html`<${Callout} kind="warning">The models could not be loaded: ${errorMessage(modelsError)}</${Callout}>` : null}
      ${chosen && chosen.operations ? html`<p class="small muted">${fmtFlops(chosen.operations)} per inference${chosen.partial_analysis ? " · partial analysis" : ""}</p>` : null}
      <${Field} label="Name" required error=${touched ? problem : null}>
        <${Input}
          value=${name}
          onChange=${(v) => {
            setName(v);
            setNamed(true);
          }}
          maxlength="80"
          autocomplete="off"
          onEnter=${go}
        />
      </${Field}>
      ${!airAvailable
        ? html`<${Callout} kind="info" title="Exploration engine not installed: steps 1, 2 and 6 only." />`
        : null}
      ${error ? html`<${Callout} kind="error" title="The study was not created">${errorMessage(error)}</${Callout}>` : null}
      <button type="submit" hidden></button>
    </form>
  </${Dialog}>`;
}

function RenameStudyDialog({ target }) {
  const { update, closeDialog } = useStudy();
  const [name, setName] = useState(target.name || "");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const problem = nameProblem(name.trim());
  const save = async () => {
    setTouched(true);
    if (problem) return;
    if (name.trim() === target.name) {
      closeDialog(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await update({ name: name.trim() }, target.id);
      toast.success("Study renamed.");
      closeDialog(next);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return html`<${Dialog}
    open=${true}
    size="sm"
    title="Rename study"
    onClose=${() => closeDialog(null)}
    footer=${html`
      <${Button} variant="secondary" onClick=${() => closeDialog(null)}>Cancel</${Button}>
      <${Button} variant="primary" loading=${busy} onClick=${save}>Save</${Button}>
    `}
  >
    <form novalidate class="form-stack" onSubmit=${(e) => { e.preventDefault(); save(); }}>
      <${Field} label="Name" required error=${touched ? problem : null}>
        <${Input} value=${name} onChange=${setName} maxlength="80" autocomplete="off" onEnter=${save} />
      </${Field}>
      ${error ? html`<${Callout} kind="error">${errorMessage(error)}</${Callout}>` : null}
      <button type="submit" hidden></button>
    </form>
  </${Dialog}>`;
}

/** "ResNet-18", or "ResNet-18 (2)" when a study of that name exists already. */
export function uniqueName(base, studies = []) {
  const names = new Set((studies || []).map((s) => s.name));
  const root = String(base || "Study").slice(0, 72);
  if (!names.has(root)) return root;
  for (let i = 2; i < 100; i++) {
    const candidate = `${root} (${i})`;
    if (!names.has(candidate)) return candidate;
  }
  return root;
}

export function StudyMissing() {
  return html`<${PageHeader} title="Study not found" />
    <${EmptyState}
      icon="flask-conical"
      title="This study does not exist"
      action=${html`<${Button} href="#/" variant="primary" icon="house">Your studies</${Button}>`}
    />`;
}

