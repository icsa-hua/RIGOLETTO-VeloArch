/**
 * Application state shared by every page: server info, settings, colour theme and the data scope of the exploration
 * engine (an AIrchitec scenario: "base" = the read-only base data, or the data set of a study — its id).
 *
 * Exports
 *   AppCtx, useApp()          {info, infoError, settings, saveSettings(patch) → Promise<settings>, theme
 *                             ("light"|"dark"|"system"), setTheme(theme), resolvedTheme ("light"|"dark"),
 *                             refreshInfo() → Promise, airAvailable (bool), ready (info loaded or failed)}
 *                             info = GET /api/info, settings = GET /api/settings
 *   AppProvider               provides AppCtx; applies the theme to <html data-theme> and fires the DOM event
 *                             THEME_EVENT on document whenever the effective theme changes (charts listen to it)
 *   ScenarioCtx, useScenario() {scenario, setScenario(name), scenarios (from GET /airchitec/api/status), status (that
 *                             response), statusError, isBase, available, rev, bump(), needScenario(reason) →
 *                             Promise<name|null>, openNewScenario(reason?) → Promise<name|null>, openChanges(),
 *                             dialog, closeDialog(result)}
 *                             - rev: a counter; bump() after every AIrchitec write so views that depend on it reload
 *                             - needScenario(reason): resolves at once with the current scenario when it is a named
 *                               one; in "base" (read-only) it opens the prompt (pick or create) and resolves with the
 *                               chosen name, or null when the user cancels
 *   ScenarioProvider          provides ScenarioCtx (needs AppCtx above it)
 *   storage                   {get(key, fallback), set(key, value), remove(key)}: localStorage that never throws
 *   THEME_KEY, SCENARIO_KEY, THEME_EVENT, BASE_SCENARIO, DEFAULT_SCENARIO (legacy name of the hand-over scenario;
 *   no longer selected automatically: the scope follows the current study, see lib/study.js)
 *   In the UI a scenario is called "study data" (a study's own data set) or "base data"; the dialogs of
 *   lib/airchitec.js (ScenarioDialogs) speak of studies, never of scenarios.
 */
import { createContext, html, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "./preact.js";
import { air, velo, withScenario } from "./api.js";

export const THEME_KEY = "veloarch.theme";
export const SCENARIO_KEY = "veloarch.scenario";
export const THEME_EVENT = "veloarch:themechange";
export const BASE_SCENARIO = "base";
export const DEFAULT_SCENARIO = "veloarch";

export const storage = {
  get(key, fallback = null) {
    try {
      const v = window.localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // storage unavailable (private mode, quota): the setting lasts for this page only
    }
  },
  remove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

export const AppCtx = createContext(null);
export const ScenarioCtx = createContext(null);
export const useApp = () => useContext(AppCtx);
export const useScenario = () => useContext(ScenarioCtx);

const DARK_QUERY = "(prefers-color-scheme: dark)";

function readTheme() {
  const t = storage.get(THEME_KEY, "light");
  return t === "light" || t === "dark" ? t : t === "system" ? "system" : "light";
}

function resolveTheme(theme) {
  if (theme === "light" || theme === "dark") return theme;
  return window.matchMedia && window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

export function AppProvider({ children }) {
  const [info, setInfo] = useState(null);
  const [infoError, setInfoError] = useState(null);
  const [settings, setSettings] = useState(null);
  const [ready, setReady] = useState(false);
  const [theme, setThemeState] = useState(readTheme);
  const [resolvedTheme, setResolvedTheme] = useState(() => resolveTheme(readTheme()));

  const refreshInfo = useCallback(async () => {
    try {
      const [nextInfo, nextSettings] = await Promise.all([velo.get("/api/info"), velo.get("/api/settings").catch(() => null)]);
      setInfo(nextInfo);
      if (nextSettings) setSettings(nextSettings);
      setInfoError(null);
    } catch (err) {
      setInfoError(err);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    refreshInfo();
  }, [refreshInfo]);

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    setResolvedTheme(resolveTheme(theme));
    if (theme !== "system" || !window.matchMedia) return undefined;
    const mql = window.matchMedia(DARK_QUERY);
    const onChange = () => setResolvedTheme(resolveTheme("system"));
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [theme]);

  const firstTheme = useRef(true);
  useEffect(() => {
    if (firstTheme.current) {
      firstTheme.current = false;
      return;
    }
    document.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: { theme: resolvedTheme } }));
  }, [resolvedTheme]);

  const setTheme = useCallback((next) => {
    const value = next === "light" || next === "dark" ? next : "system";
    storage.set(THEME_KEY, value);
    setThemeState(value);
  }, []);

  const saveSettings = useCallback(async (patch) => {
    const next = await velo.put("/api/settings", patch);
    setSettings(next);
    refreshInfo();
    return next;
  }, [refreshInfo]);

  const value = useMemo(
    () => ({
      info,
      infoError,
      settings,
      saveSettings,
      theme,
      setTheme,
      resolvedTheme,
      refreshInfo,
      ready,
      airAvailable: !!(info && info.airchitec && info.airchitec.available),
    }),
    [info, infoError, settings, saveSettings, theme, setTheme, resolvedTheme, refreshInfo, ready],
  );
  return html`<${AppCtx.Provider} value=${value}>${children}</${AppCtx.Provider}>`;
}

export function ScenarioProvider({ children }) {
  const { airAvailable } = useApp();
  const [scenario, setScenarioState] = useState(() => storage.get(SCENARIO_KEY, null));
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [rev, setRev] = useState(0);
  const [dialog, setDialog] = useState(null);

  const setScenario = useCallback((name) => {
    const value = name || BASE_SCENARIO;
    storage.set(SCENARIO_KEY, value);
    setScenarioState(value);
  }, []);

  const bump = useCallback(() => setRev((r) => r + 1), []);

  // Load the exploration engine's status for the current data scope. A stored name is first checked against the
  // scenario list (so the data of a study deleted elsewhere falls back quietly to the base data); a network or server
  // failure keeps the choice and reports the error. The current study (lib/study.js) sets the scope to its own data.
  const known = useRef(new Set());
  useEffect(() => {
    if (!airAvailable) return undefined;
    let alive = true;
    const requested = scenario || BASE_SCENARIO;
    const fallback = () => BASE_SCENARIO;
    (async () => {
      try {
        if (requested !== BASE_SCENARIO && !known.current.has(requested)) {
          const names = (await air.get("/api/scenarios")).map((s) => s.name);
          if (!alive) return;
          known.current = new Set(names);
          if (!names.includes(requested)) {
            setScenario(fallback(names));
            return;
          }
        }
        const st = await air.get(withScenario("/api/status", requested));
        if (!alive) return;
        const names = (st.scenarios || []).map((s) => s.name);
        known.current = new Set(names);
        setStatus(st);
        setStatusError(null);
      } catch (err) {
        if (!alive) return;
        if (err.status === 404 && requested !== BASE_SCENARIO) {
          setScenario(BASE_SCENARIO);
          return;
        }
        setStatusError(err);
      }
    })();
    return () => {
      alive = false;
    };
  }, [airAvailable, scenario, rev, setScenario]);

  const current = scenario || BASE_SCENARIO;
  const scenarios = (status && status.scenarios) || [];

  const openDialog = useCallback(
    (type, extra = {}) =>
      new Promise((resolve) => {
        setDialog({ type, resolve, ...extra });
      }),
    [],
  );

  const closeDialog = useCallback((result = null) => {
    setDialog((d) => {
      if (d && d.resolve) d.resolve(result);
      return null;
    });
  }, []);

  const needScenario = useCallback(
    (reason) => {
      if (!airAvailable) return Promise.resolve(null);
      if (current !== BASE_SCENARIO) return Promise.resolve(current);
      return openDialog("need", { reason });
    },
    [airAvailable, current, openDialog],
  );

  const openNewScenario = useCallback((reason) => openDialog("new", { reason }), [openDialog]);
  const openChanges = useCallback(() => openDialog("changes"), [openDialog]);

  const value = useMemo(
    () => ({
      scenario: current,
      setScenario,
      scenarios,
      status,
      statusError,
      isBase: current === BASE_SCENARIO,
      available: airAvailable,
      rev,
      bump,
      needScenario,
      openNewScenario,
      openChanges,
      dialog,
      closeDialog,
    }),
    [current, setScenario, scenarios, status, statusError, airAvailable, rev, bump, needScenario, openNewScenario, openChanges, dialog, closeDialog],
  );
  return html`<${ScenarioCtx.Provider} value=${value}>${children}</${ScenarioCtx.Provider}>`;
}
