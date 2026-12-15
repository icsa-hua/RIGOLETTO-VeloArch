/**
 * HTTP client for the VeloArch API (/api/...) and the mounted AIrchitec API (/airchitec/api/...).
 * JSON in and out, same-origin credentials, the CSRF header "X-VeloArch: 1" on every non-GET request, and readable
 * errors: a failed request rejects with an ApiError whose message is a plain sentence.
 *
 * Exports
 *   velo(path, opts)                 VeloArch request; path is "/api/...". Resolves with parsed JSON (text for non-JSON,
 *                                    null for 204). opts: {method, body, query, headers, signal, raw}
 *                                      body: object/array → JSON; FormData, Blob, URLSearchParams, string sent as is
 *                                      query: {key: value}; null/undefined/"" skipped, arrays joined with ","
 *                                      raw: true → resolve with the fetch Response (still rejects on HTTP errors)
 *   air(path, opts)                  AIrchitec request; path is AIrchitec's documented path ("/api/status"),
 *                                    sent to "/airchitec" + path
 *   velo.get(path, opts) .post(path, body, opts) .put .patch .del(path, opts) .upload(path, formData, opts)
 *   air.get / air.post / air.put / air.patch / air.del / air.upload        (same, for AIrchitec)
 *   postJSON(url, body, opts), putJSON(url, body, opts), patchJSON(url, body, opts), del(url, opts)
 *                                    full URLs ("/api/…" or "/airchitec/api/…")
 *   upload(url, formData, {onProgress(fraction), signal, method = "POST"})
 *                                    multipart upload with progress (XMLHttpRequest); same errors as above
 *   withScenario(path, scenario)     appends "scenario=<name>" to a path (no-op when scenario is empty)
 *   airUrl(path)                     "/airchitec" + path, for links and downloads (AIR_PREFIX = "/airchitec")
 *   download(url, filename?)         starts a GET download by link navigation (uses the browser's auth/cookies)
 *   downloadBlob(data, filename, type)  saves client-side data (string, object → JSON, Blob) as a file
 *   ApiError                         Error subclass: .status (0 = network failure), .detail (raw), .url, .source
 *                                    ("velo" | "air"), .rawMessage (message before clean-up)
 *   errorMessage(err)                readable text for any thrown value
 *   setMessageCleaner(source, fn)    post-processes the error texts of one API (lib/airchitec.js registers plain())
 *   useApi(source, deps, opts)       hook → {data, error, loading, reload, setData}; source is a URL string (velo or
 *                                    "/airchitec/…") or a function returning a promise. Keeps the previous data while
 *                                    reloading the same source (pair with <Loading>); opts: {enabled = true}
 *   useAction(fn)                    hook → [run, {busy, error, reset}] for buttons: run(...args) awaits fn, captures
 *                                    the error (returns undefined on failure) and tracks busy
 *   onWorkspaceChange(fn)            fn() runs once when a response names another workspace (header
 *                                    X-VeloArch-Workspace) than the first one this page saw: the session was replaced
 *   forgetWorkspace()                stop watching (before a deliberate reset)
 *   watchWorkspaceAfresh()           the next workspace named becomes the first one (after a deliberate reset)
 */
import { useCallback, useEffect, useRef, useState } from "./preact.js";

export const AIR_PREFIX = "/airchitec";
const NETWORK_MESSAGE = "Cannot reach the VeloArch server. Check that it is running and try again.";
const cleaners = {};

export class ApiError extends Error {
  constructor(message, { status = 0, detail = null, url = "", source = "velo", rawMessage = message } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.url = url;
    this.source = source;
    this.rawMessage = rawMessage;
  }
}

// The server gives each visitor a temporary workspace and names it in every answer. Another name later means the
// workspace was replaced (idle too long, reset in another tab, server restart): the page's state no longer applies.
const workspace = { first: null, changed: false, off: false, handler: null };

export function onWorkspaceChange(fn) {
  workspace.handler = fn;
}

export function forgetWorkspace() {
  workspace.off = true;
}

export function watchWorkspaceAfresh() {
  workspace.first = null;
}

function noteWorkspace(token) {
  if (!token || workspace.off || workspace.changed) return;
  if (workspace.first === null) workspace.first = token;
  else if (token !== workspace.first) {
    workspace.changed = true;
    if (workspace.handler) workspace.handler();
  }
}

export function setMessageCleaner(source, fn) {
  cleaners[source] = fn;
}

export function errorMessage(err) {
  if (err === null || err === undefined) return "";
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message || err.name || "Unexpected error.";
  if (typeof err === "object" && typeof err.message === "string") return err.message;
  return String(err);
}

const sourceOf = (url) => (String(url).startsWith(`${AIR_PREFIX}/`) ? "air" : "velo");

function withQuery(url, query) {
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === "") continue;
    params.append(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  const qs = params.toString();
  if (!qs) return url;
  return url + (url.includes("?") ? "&" : "?") + qs;
}

export function withScenario(path, scenario) {
  if (!scenario) return path;
  return path + (path.includes("?") ? "&" : "?") + "scenario=" + encodeURIComponent(scenario);
}

export const airUrl = (path) => AIR_PREFIX + path;

/** One pydantic/FastAPI "detail" value as a sentence. */
function detailText(detail) {
  if (detail === null || detail === undefined) return "";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (!item || typeof item !== "object") return String(item);
        const where = Array.isArray(item.loc)
          ? item.loc.filter((p) => !["body", "query", "path", "header", "form", "cookie"].includes(p)).join(".")
          : "";
        const msg = String(item.msg || item.message || "is not valid").replace(/^Value error, /, "");
        return where ? `${where}: ${msg}` : msg;
      })
      .join("; ");
  }
  if (typeof detail === "object") {
    if (typeof detail.message === "string") return detail.message;
    if (typeof detail.detail === "string") return detail.detail;
    if (typeof detail.error === "string") return detail.error;
    return JSON.stringify(detail);
  }
  return String(detail);
}

function statusText(status) {
  if (status === 401) return "Your session ended. Reload the page.";
  if (status === 403) return "This action is not allowed.";
  if (status === 404) return "Not found.";
  if (status === 413) return "The upload is larger than the server accepts.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status === 503) return "VeloArch is busy right now. Try again in a few minutes.";
  if (status >= 500) return `The server could not complete the request (HTTP ${status}). See the server log for details.`;
  return `The request failed (HTTP ${status}).`;
}

function makeError(status, body, url) {
  const source = sourceOf(url);
  let detail = null;
  let raw = "";
  if (body && typeof body === "object") {
    detail = body.detail !== undefined ? body.detail : body.error !== undefined ? body.error : body;
    raw = detailText(detail);
  } else if (typeof body === "string" && body && body.length < 300 && !/^\s*</.test(body) && (status < 500 || status === 503)) {
    raw = body.trim();
  }
  if (!raw) raw = statusText(status);
  const clean = cleaners[source] ? cleaners[source](raw) || raw : raw;
  return new ApiError(clean, { status, detail, url, source, rawMessage: raw });
}

async function readBody(res) {
  if (res.status === 204) return null;
  const type = res.headers.get("content-type") || "";
  if (type.includes("json")) {
    try {
      return await res.json();
    } catch {
      return null;
    }
  }
  return res.text();
}

const isPlainBody = (b) =>
  b instanceof FormData || b instanceof Blob || b instanceof URLSearchParams || b instanceof ArrayBuffer || typeof b === "string";

async function request(url, opts = {}) {
  const { method = "GET", body, query, headers = {}, signal, raw = false } = opts;
  const finalHeaders = { Accept: "application/json", ...headers };
  if (method !== "GET" && method !== "HEAD") finalHeaders["X-VeloArch"] = "1";
  let payload;
  if (body !== undefined && body !== null) {
    if (isPlainBody(body)) {
      payload = body;
    } else {
      payload = JSON.stringify(body);
      finalHeaders["Content-Type"] = "application/json";
    }
  }
  const target = withQuery(url, query);
  let res;
  try {
    res = await fetch(target, { method, headers: finalHeaders, body: payload, credentials: "same-origin", signal });
  } catch (err) {
    if (err && err.name === "AbortError") throw err;
    throw new ApiError(NETWORK_MESSAGE, { status: 0, url: target, source: sourceOf(url) });
  }
  noteWorkspace(res.headers.get("X-VeloArch-Workspace"));
  if (!res.ok) throw makeError(res.status, await readBody(res), target);
  if (raw) return res;
  return readBody(res);
}

function client(prefix) {
  const call = (path, opts) => request(prefix + path, opts);
  call.get = (path, opts) => request(prefix + path, { ...opts, method: "GET" });
  call.post = (path, body, opts) => request(prefix + path, { ...opts, method: "POST", body });
  call.put = (path, body, opts) => request(prefix + path, { ...opts, method: "PUT", body });
  call.patch = (path, body, opts) => request(prefix + path, { ...opts, method: "PATCH", body });
  call.del = (path, opts) => request(prefix + path, { ...opts, method: "DELETE" });
  call.upload = (path, formData, opts) => upload(prefix + path, formData, opts);
  return call;
}

export const velo = client("");
export const air = client(AIR_PREFIX);

export const postJSON = (url, body, opts) => request(url, { ...opts, method: "POST", body });
export const putJSON = (url, body, opts) => request(url, { ...opts, method: "PUT", body });
export const patchJSON = (url, body, opts) => request(url, { ...opts, method: "PATCH", body });
export const del = (url, opts) => request(url, { ...opts, method: "DELETE" });

// Files above DIRECT_UPLOAD_MAX go up in chunks first (POST /api/uploads, then PUT /api/uploads/<id>?offset=…):
// some hosts (Google Cloud Run) refuse request bodies over 32 MB. The form then names the upload in "<field>_upload".
const DIRECT_UPLOAD_MAX = 24 * 1024 * 1024;
const UPLOAD_CHUNK = 8 * 1024 * 1024;

async function uploadChunked(file, { onBytes, signal }) {
  const start = await velo.post("/api/uploads", { name: file.name, size: file.size }, { signal });
  const chunk = Math.min(start.chunk_size || UPLOAD_CHUNK, UPLOAD_CHUNK);
  for (let offset = 0; offset < file.size; offset += chunk) {
    if (signal && signal.aborted) throw new DOMException("The upload was cancelled.", "AbortError");
    await uploadDirect(`/api/uploads/${encodeURIComponent(start.id)}?offset=${offset}`,
      file.slice(offset, offset + chunk), {
        method: "PUT", signal,
        onProgress: (f) => onBytes(offset + f * Math.min(chunk, file.size - offset)),
      });
    onBytes(Math.min(offset + chunk, file.size));
  }
  return start.id;
}

export async function upload(url, formData, { onProgress, signal, method = "POST" } = {}) {
  const entries = [...formData.entries()];
  const big = entries.filter(([, v]) => v instanceof Blob && v.size > DIRECT_UPLOAD_MAX);
  if (!big.length || !url.startsWith("/api/")) return uploadDirect(url, formData, { onProgress, signal, method });
  const total = entries.reduce((n, [, v]) => n + (v instanceof Blob ? v.size : 0), 0) || 1;
  let done = 0;
  const form = new FormData();
  for (const [key, value] of entries) {
    if (value instanceof Blob && value.size > DIRECT_UPLOAD_MAX) {
      const base = done;
      const id = await uploadChunked(value, { signal, onBytes: (b) => onProgress && onProgress((base + b) / total) });
      done += value.size;
      form.append(`${key}_upload`, id);
    } else {
      form.append(key, value);
    }
  }
  return uploadDirect(url, form, {
    signal, method,
    onProgress: onProgress && ((f) => onProgress((done + f * (total - done)) / total)),
  });
}

function uploadDirect(url, formData, { onProgress, signal, method = "POST" } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.withCredentials = true;
    xhr.setRequestHeader("X-VeloArch", "1");
    xhr.setRequestHeader("Accept", "application/json");
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
      };
    }
    xhr.onload = () => {
      noteWorkspace(xhr.getResponseHeader("X-VeloArch-Workspace"));
      const type = xhr.getResponseHeader("content-type") || "";
      let body = xhr.responseText;
      if (type.includes("json")) {
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          body = null;
        }
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.status === 204 ? null : body);
      else reject(makeError(xhr.status, body, url));
    };
    xhr.onerror = () => reject(new ApiError(NETWORK_MESSAGE, { status: 0, url, source: sourceOf(url) }));
    xhr.onabort = () => reject(new DOMException("The upload was cancelled.", "AbortError"));
    if (signal) {
      if (signal.aborted) {
        xhr.abort();
        return;
      }
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    xhr.send(formData);
  });
}

export function download(url, filename = "") {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function downloadBlob(data, filename, type = "application/octet-stream") {
  let blob;
  if (data instanceof Blob) blob = data;
  else if (typeof data === "string") blob = new Blob([data], { type });
  else blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  download(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function useApi(source, deps = [], { enabled = true } = {}) {
  const key = typeof source === "string" ? source : null;
  const allDeps = key === null ? deps : [key, ...deps];
  const [state, setState] = useState({ data: undefined, error: null, loading: enabled, depsKey: null });
  const seq = useRef(0);
  const depsKey = JSON.stringify(allDeps.map((d) => (typeof d === "function" ? "fn" : d)));

  const load = useCallback(() => {
    if (!enabled) return Promise.resolve(undefined);
    const mine = ++seq.current;
    setState((s) => ({
      data: s.depsKey === depsKey ? s.data : undefined,
      error: null,
      loading: true,
      depsKey,
    }));
    const promise = typeof source === "function" ? source() : request(source);
    return Promise.resolve(promise).then(
      (data) => {
        if (mine === seq.current) setState({ data, error: null, loading: false, depsKey });
        return data;
      },
      (error) => {
        if (error && error.name === "AbortError") return undefined;
        if (mine === seq.current) setState((s) => ({ data: s.data, error, loading: false, depsKey }));
        return undefined;
      },
    );
  }, [depsKey, enabled]);

  useEffect(() => {
    load();
    return () => {
      seq.current += 1;
    };
  }, [load]);

  const setData = useCallback((next) => {
    setState((s) => ({ ...s, data: typeof next === "function" ? next(s.data) : next }));
  }, []);

  return { data: state.data, error: state.error, loading: state.loading, reload: load, setData };
}

export function useAction(fn) {
  const [state, setState] = useState({ busy: false, error: null });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false;
  }, []);
  const run = useCallback(async (...args) => {
    setState({ busy: true, error: null });
    try {
      const result = await fnRef.current(...args);
      if (alive.current) setState({ busy: false, error: null });
      return result;
    } catch (error) {
      if (alive.current) setState({ busy: false, error });
      return undefined;
    }
  }, []);
  const reset = useCallback(() => setState({ busy: false, error: null }), []);
  return [run, { busy: state.busy, error: state.error, reset }];
}
