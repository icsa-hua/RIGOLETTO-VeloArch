/**
 * Hash router: addresses look like "#/models/m_0123456789" or "#/analysis?models=a,b&hw=VPU".
 *
 * Exports
 *   parseHash(hash = location.hash)  → {path, parts, query, raw}: path "/models/abc", parts ["models", "abc"]
 *                                    (each part URI-decoded; a malformed escape is kept as typed), query URLSearchParams
 *   useRoute()                       hook: the current route, re-rendered on every navigation
 *   navigate(to, {replace = false})  go to "#/models", "/models" or "models" (optionally with "?query")
 *   href(path, query?)               "#/analysis?models=a,b": query values may be strings, numbers or arrays (joined
 *                                    with ","); null/undefined/"" are left out. Path segments are not re-encoded, so
 *                                    encode ids yourself: href(`/models/${encodeURIComponent(id)}`)
 *   setQuery(patch, {replace = true}) merges into the current query (null/undefined/"" removes a key) and navigates
 *                                    (replace keeps the back button for real page changes)
 *   queryList(query, key)            "a,b" → ["a", "b"] ([] when missing)
 *   matchRoute(routes, path)         first route whose `path` pattern matches → {route, params} | null; `path` is a
 *                                    path string or the decoded `parts` array of parseHash (safe for ids with "/").
 *                                    Patterns: "/models/:id" (one segment), "/dse/results/:uc/*view" (the rest, ≥ 1
 *                                    segment, joined with "/")
 *   useDocumentTitle(title)          sets document.title to "<title> · VeloArch" while the component is mounted
 */
import { useEffect, useState } from "./preact.js";

const NAV_EVENT = "veloarch:navigate";
const APP_NAME = "VeloArch";

function safeDecode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function parseHash(hash = window.location.hash) {
  const raw = String(hash || "").replace(/^#/, "");
  const q = raw.indexOf("?");
  const pathPart = q >= 0 ? raw.slice(0, q) : raw;
  const queryPart = q >= 0 ? raw.slice(q + 1) : "";
  const parts = pathPart.split("/").filter(Boolean).map(safeDecode);
  return { path: "/" + parts.join("/"), parts, query: new URLSearchParams(queryPart), raw };
}

function toHash(to) {
  const s = String(to || "");
  if (s.startsWith("#/")) return s;
  if (s.startsWith("#")) return "#/" + s.slice(1);
  if (s.startsWith("/")) return "#" + s;
  return "#/" + s;
}

function notify() {
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function navigate(to, { replace = false } = {}) {
  const target = toHash(to);
  if (replace) {
    window.history.replaceState(window.history.state, "", target);
    notify();
  } else if (window.location.hash === target) {
    notify();
  } else {
    window.location.hash = target;
  }
}

function queryString(query) {
  if (!query) return "";
  const params = new URLSearchParams();
  const entries = query instanceof URLSearchParams ? [...query.entries()] : Object.entries(query);
  for (const [key, value] of entries) {
    if (value === null || value === undefined || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length) params.set(key, value.join(","));
    } else {
      params.set(key, String(value));
    }
  }
  // keep commas readable in addresses ("models=a,b" rather than "models=a%2Cb")
  return params.toString().replace(/%2C/gi, ",");
}

export function href(path, query) {
  const base = toHash(path);
  const qs = queryString(query);
  return qs ? `${base}?${qs}` : base;
}

export function setQuery(patch, { replace = true } = {}) {
  const current = parseHash();
  const merged = Object.fromEntries(current.query.entries());
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) delete merged[key];
    else merged[key] = Array.isArray(value) ? value.join(",") : String(value);
  }
  navigate(href(current.path, merged), { replace });
}

export function queryList(query, key) {
  const value = query && query.get(key);
  return value ? value.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

export function useRoute() {
  const [route, setRoute] = useState(() => parseHash());
  useEffect(() => {
    const update = () => setRoute(parseHash());
    window.addEventListener("hashchange", update);
    window.addEventListener(NAV_EVENT, update);
    return () => {
      window.removeEventListener("hashchange", update);
      window.removeEventListener(NAV_EVENT, update);
    };
  }, []);
  return route;
}

function matchPattern(pattern, parts) {
  const segs = pattern.split("/").filter(Boolean);
  const params = {};
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.startsWith("*")) {
      const rest = parts.slice(i);
      if (!rest.length) return null;
      params[seg.slice(1)] = rest.join("/");
      return params;
    }
    if (i >= parts.length) return null;
    if (seg.startsWith(":")) params[seg.slice(1)] = parts[i];
    else if (seg !== parts[i]) return null;
  }
  return segs.length === parts.length ? params : null;
}

export function matchRoute(routes, path) {
  const parts = Array.isArray(path) ? path : String(path || "/").split("/").filter(Boolean);
  for (const route of routes) {
    const params = matchPattern(route.path, parts);
    if (params) return { route, params };
  }
  return null;
}

export function useDocumentTitle(title) {
  useEffect(() => {
    if (!title) return undefined;
    const previous = document.title;
    document.title = `${title} · ${APP_NAME}`;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
