// Boot: renders the app into #app and installs the page-wide safety nets.
import { html, render } from "./lib/preact.js";
import { errorMessage } from "./lib/api.js";
import { toast } from "./lib/components.js";
import { loadSession, showSessionNotice } from "./lib/session.js";
import { App } from "./app.js";

// a file dropped outside a drop zone must not make the browser leave the app to open it
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// an action that failed without its own error handling still tells the user what happened
window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  if (reason && reason.name === "AbortError") {
    event.preventDefault();
    return;
  }
  toast(errorMessage(reason) || "Something went wrong.", { kind: "error", title: "Unexpected error" });
});

// the session first: its answer sets the workspace cookie that every later request shares
await loadSession();
const root = document.getElementById("app");
root.textContent = "";
render(html`<${App} />`, root);
showSessionNotice();
