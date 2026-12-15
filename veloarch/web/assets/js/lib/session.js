/**
 * This visitor's session: a private, temporary workspace on the server (deleted after a while idle or with
 * "Start over") and the lock that keeps own model files and the server settings closed until the password is given.
 *
 * Hit and go: every new visit starts empty. A tab without the visit flag (sessionStorage) asks the other open tabs
 * (BroadcastChannel "veloarch") whether one is alive; when none answers within PING_MS it resets the workspace before
 * anything else loads, otherwise it joins their workspace. A reload keeps the flag, and so the work.
 *
 * Exports
 *   loadSession() → Promise<session>   the visit check above, then GET /api/session; main.js awaits it before the first
 *                                       render (the answers set the workspace cookie that later requests share)
 *   refreshSession() → Promise<session>
 *   sessionNow()      the same, read once (for plain functions)
 *   useSession()      → {workspace: "private"|"shared", idle_minutes, lock, unlocked, can_unlock,
 *                       partner_ips_in_explorations, loaded}; when the server did not answer: open and shared
 *   unlock() → Promise<bool>            opens the Unlock dialog; true once unlocked (at once when already open)
 *   startOver() → Promise               asks, deletes the workspace (POST /api/session/reset), reloads at #/
 *   showSessionNotice()                 the "session ended" toast after the reload that replaced the workspace
 *   UnlockHost        the Unlock dialog, mounted once by the shell (it reloads exploration data after unlocking)
 *   LockedBlock{title = "Your own model", class}   compact locked block: lock icon, title and Unlock
 *   UnlockButton{size = "sm", variant = "secondary"}  "Unlock" with a lock icon
 */
import { html, useEffect, useState } from "./preact.js";
import { errorMessage, forgetWorkspace, onWorkspaceChange, velo, watchWorkspaceAfresh } from "./api.js";
import { SCENARIO_KEY, storage, useScenario } from "./store.js";
import { STUDY_KEY } from "./study.js";
import { Button, Dialog, Field, Icon, Input, confirm, createStore, cx, toast, useStore } from "./components.js";

const OPEN = {
  workspace: "shared",
  idle_minutes: null,
  lock: false,
  unlocked: true,
  can_unlock: false,
  partner_ips_in_explorations: true,
  loaded: false,
};
const NOTICE_KEY = "veloarch.sessionEnded";
const VISIT_KEY = "veloarch.visit";
const PING_MS = 300;
const sessionStore = createStore(OPEN);
const unlockStore = createStore(null); // {resolve} of the open dialog, or null

export const useSession = () => useStore(sessionStore);
export const sessionNow = () => sessionStore.get();

/** Forgets what this browser remembers of a workspace: last study, data scope, unsaved wizard drafts. */
function forgetLocal() {
  storage.remove(STUDY_KEY);
  storage.remove(SCENARIO_KEY);
  try {
    Object.keys(window.localStorage)
      .filter((k) => k.startsWith("veloarch.draft."))
      .forEach((k) => storage.remove(k));
  } catch {
    // no local storage: nothing remembered
  }
}

export async function refreshSession() {
  try {
    const next = { ...OPEN, ...(await velo.get("/api/session")), loaded: true };
    if (JSON.stringify(next) !== JSON.stringify(sessionStore.get())) sessionStore.set(next);
  } catch {
    // an older server or a failure: keep what is known; the server still enforces the lock
  }
  return sessionStore.get();
}

// ------------------------------------------------------------------------------------------------ hit and go
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("veloarch") : null;
let booted = false; // this tab is part of the visit: it answers the pings of new tabs
if (channel) {
  channel.addEventListener("message", (e) => {
    if (e.data === "ping" && booted) channel.postMessage("alive");
  });
}

function otherTabAlive() {
  if (!channel) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onMessage = (e) => {
      if (e.data !== "alive") return;
      clearTimeout(timer);
      channel.removeEventListener("message", onMessage);
      resolve(true);
    };
    const timer = setTimeout(() => {
      channel.removeEventListener("message", onMessage);
      resolve(false);
    }, PING_MS);
    channel.addEventListener("message", onMessage);
    channel.postMessage("ping");
  });
}

function visitFlag(set) {
  try {
    if (set) window.sessionStorage.setItem(VISIT_KEY, "1");
    return window.sessionStorage.getItem(VISIT_KEY) === "1";
  } catch {
    return true; // no session storage: never reset on our own
  }
}

export async function loadSession() {
  if (!visitFlag() && !(await otherTabAlive())) {
    try {
      await velo.post("/api/session/reset"); // a shared workspace answers 409: nothing to clear then
      forgetLocal();
    } catch {
      // keep going with what the server has
    }
    watchWorkspaceAfresh();
  }
  visitFlag(true);
  booted = true;
  return refreshSession();
}

export function unlock() {
  if (sessionStore.get().unlocked) return Promise.resolve(true);
  return new Promise((resolve) => unlockStore.set({ resolve }));
}

// ------------------------------------------------------------------------------------------------ fresh start
function readNotice() {
  try {
    return JSON.parse(window.sessionStorage.getItem(NOTICE_KEY) || "null");
  } catch {
    return null;
  }
}

function writeNotice(value) {
  try {
    if (value) window.sessionStorage.setItem(NOTICE_KEY, JSON.stringify(value));
    else window.sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    // no session storage: no notice after the reload
  }
}

// a replacement right after the previous one (cookies refused?) must not reload in a loop
const lastRestart = (readNotice() || {}).at || 0;

/** Forgets the last study and data scope (they belonged to the old workspace) and reloads at #/. */
function restart(notice) {
  forgetWorkspace();
  forgetLocal();
  writeNotice(notice ? { at: Date.now(), shown: false } : null);
  window.location.hash = "#/";
  window.location.reload();
}

onWorkspaceChange(() => {
  if (Date.now() - lastRestart < 20000) {
    toast("Your session ended. Reload the page.", { kind: "warning" });
    return;
  }
  restart(true);
});

export function showSessionNotice() {
  const n = readNotice();
  if (!n || n.shown) return;
  writeNotice({ ...n, shown: true });
  toast("Your session ended. Starting fresh.", { kind: "info" });
}

export async function startOver() {
  const ok = await confirm({
    title: "Start over?",
    message: "Everything in this session is deleted.",
    confirmLabel: "Start over",
    cancelLabel: "Cancel",
    danger: true,
  });
  if (!ok) return;
  forgetWorkspace();
  try {
    await velo.post("/api/session/reset");
  } catch (err) {
    toast.error(errorMessage(err), { title: "Not started over" });
    return;
  }
  restart(false);
}

// ------------------------------------------------------------------------------------------------ unlock
function UnlockDialog({ onDone }) {
  const s = useSession();
  const { bump } = useScenario() || {};
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    if (e) e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await velo.post("/api/session/unlock", { password });
      await refreshSession();
      if (bump) bump();
      onDone(true);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return html`<${Dialog}
    open=${true}
    size="sm"
    title=${html`<span class="row gap-8"><${Icon} name="lock" />Unlock</span>`}
    onClose=${busy ? null : () => onDone(false)}
    footer=${s.can_unlock
      ? html`<${Button} variant="secondary" disabled=${busy} onClick=${() => onDone(false)}>Cancel</${Button}>
          <${Button} variant="primary" icon="lock-open" loading=${busy} disabled=${!password} onClick=${submit}>Unlock</${Button}>`
      : html`<${Button} variant="secondary" onClick=${() => onDone(false)}>Close</${Button}>`}
  >
    ${s.can_unlock
      ? html`<form novalidate onSubmit=${submit}>
          <${Field} error=${error}>
            <${Input}
              type="password"
              value=${password}
              onChange=${(v) => {
                setPassword(v);
                setError(null);
              }}
              placeholder="Password"
              aria-label="Password"
              autocomplete="current-password"
              autofocus
              disabled=${busy}
            />
          </${Field}>
        </form>`
      : html`<p class="dialog-text">Locked on this server.</p>`}
  </${Dialog}>`;
}

export function UnlockHost() {
  const req = useStore(unlockStore);
  if (!req) return null;
  const done = (ok) => {
    unlockStore.set(null);
    req.resolve(ok);
  };
  return html`<${UnlockDialog} onDone=${done} />`;
}

export function UnlockButton({ size = "sm", variant = "secondary", class: cls }) {
  return html`<${Button} size=${size} variant=${variant} icon="lock" class=${cls} onClick=${() => unlock()}>Unlock</${Button}>`;
}

export function LockedBlock({ title = "Your own model", class: cls }) {
  return html`<div class=${cx("locked-block", cls)}>
    <${Icon} name="lock" class="locked-block-icon" />
    <span class="locked-block-title">${title}</span>
    <${UnlockButton} />
  </div>`;
}

/** Re-renders a caller when the session changes elsewhere (another tab unlocked): checks again on focus. */
export function useSessionOnFocus() {
  useEffect(() => {
    const onFocus = () => refreshSession();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
}
