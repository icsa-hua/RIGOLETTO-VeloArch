// Settings: theme, exploration profile, the exploration engine (AIrchitec) and facts about this installation.
import { html, useState } from "../lib/preact.js";
import { errorMessage } from "../lib/api.js";
import { fmtInt } from "../lib/format.js";
import { useApp } from "../lib/store.js";
import { AirInstallHelp } from "../lib/airchitec.js";
import { UnlockButton, useSession } from "../lib/session.js";
import {
  Button,
  Callout,
  Card,
  Code,
  Details,
  ErrorPanel,
  Field,
  Icon,
  InfoTip,
  KeyValue,
  Loading,
  PageHeader,
  RadioGroup,
  Segmented,
  Stack,
  icon,
  toast,
} from "../lib/components.js";

const THEMES = [
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
  { value: "system", label: "System", icon: "sun-moon" },
];

const PROFILES = [
  {
    value: "full",
    label: "Full",
    description: "Complete design space · minutes",
  },
  {
    value: "test",
    label: "Quick",
    description: "Reduced design space · seconds · indicative",
  },
];

const Status = ({ ok, children }) =>
  html`<span class=${ok ? "status" : "status status-muted"}><${Icon} name=${ok ? icon("circle-check") : icon("circle-minus")} size=${15} />${children}</span>`;

function AppearanceCard() {
  const { theme, setTheme, resolvedTheme } = useApp();
  return html`<${Card} title="Appearance">
    <${Field} label=${html`Theme<${InfoTip} text="Kept in this browser." />`} hint=${theme === "system" ? `Follows the system (now ${resolvedTheme}).` : null}>
      <${Segmented} value=${theme} onChange=${setTheme} options=${THEMES} />
    </${Field}>
  </${Card}>`;
}

function ProfileCard() {
  const { settings, saveSettings, airAvailable, info } = useApp();
  const { unlocked, can_unlock: canUnlock } = useSession();
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  const current = (settings && settings.dse_profile) || (info && info.airchitec && info.airchitec.profile) || null;
  const choose = async (value) => {
    if (value === current || saving) return;
    setSaving(value);
    setError(null);
    try {
      await saveSettings({ dse_profile: value });
      toast.success(`Exploration profile set to ${value === "test" ? "Quick" : "Full"}.`);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(null);
    }
  };
  return html`<${Card}
    title=${html`Exploration profile<${InfoTip} text=${airAvailable
      ? "How much of the design space the exploration engine searches. Applies to explorations started after the change; results computed earlier in this server session are reused until it restarts."
      : "Matters only for architecture exploration, which needs the exploration engine."} />`}
    actions=${unlocked || !canUnlock ? null : html`<${UnlockButton} variant="ghost" />`}
  >
    <${Stack} gap=${14}>
      <${RadioGroup}
        cards
        ariaLabel="Exploration profile"
        value=${saving || current}
        onChange=${choose}
        options=${PROFILES}
        disabled=${!airAvailable || !!saving || !unlocked}
      />
      ${error ? html`<${Callout} kind="error" title="The profile was not saved">${errorMessage(error)}</${Callout}>` : null}
    </${Stack}>
  </${Card}>`;
}

function EngineCard() {
  const { info } = useApp();
  const a = (info && info.airchitec) || {};
  const docs = info && info.features && info.features.api_docs;
  if (!a.available) {
    return html`<${Card} title=${html`Exploration engine<${InfoTip} text="Use cases, explorations and recommendations come from AIrchitec, an optional module." />`}>
      <${Stack} gap=${14}>
        <${KeyValue} items=${[["Engine", "AIrchitec"], ["Status", html`<${Status} ok=${false}>Not installed</${Status}>`]]} />
        <${AirInstallHelp} reason=${a.reason} />
      </${Stack}>
    </${Card}>`;
  }
  return html`<${Card}
    title="Exploration engine"
    actions=${docs ? html`<${Button} size="sm" variant="ghost" icon="external-link" href=${`${a.mount || "/airchitec"}/docs`} target="_blank">API reference</${Button}>` : null}
  >
    <${KeyValue}
      items=${[
        ["Engine", "AIrchitec"],
        ["Status", html`<${Status} ok=${true}>Installed</${Status}>`],
        ["Version", a.version],
      ]}
    />
  </${Card}>`;
}

function AboutCard() {
  const { info } = useApp();
  const session = useSession();
  const limits = info.limits || {};
  const features = info.features || {};
  const yesNo = (on, yes, no) => html`<${Status} ok=${!!on}>${on ? yes : no}</${Status}>`;
  return html`<${Details} summary="About this installation" meta=${`VeloArch ${info.version}`}>
    ${features.api_docs ? html`<div class="row mb-8"><${Button} size="sm" variant="ghost" icon="external-link" href="/api/docs" target="_blank">API reference</${Button}></div>` : null}
    <${KeyValue}
      items=${[
        ["VeloArch", html`${info.version}${info.commit ? html` <span class="muted">· commit <code>${info.commit}</code></span>` : null}`],
        ["Exploration engine", info.airchitec && info.airchitec.available ? `AIrchitec ${info.airchitec.version}` : html`<span class="muted">not installed</span>`],
        info.airchitec && info.airchitec.available ? ["Engine schema version", info.airchitec.schema_version] : null,
        info.airchitec && info.airchitec.available ? ["Exploration profile", info.airchitec.profile === "test" ? "Quick" : info.airchitec.profile === "full" ? "Full" : info.airchitec.profile] : null,
        info.airchitec && info.airchitec.mount ? ["Engine API address", html`<code>${info.airchitec.mount}/api</code>`] : null,
        ["Python", info.python],
        ["PyTorch", info.torch || html`<span class="muted">not installed</span>`],
        ["Data folder", info.data_dir ? html`<${Code} inline>${info.data_dir}</${Code}>` : null],
        ["Largest upload", limits.max_upload_mb !== undefined ? `${fmtInt(limits.max_upload_mb)} MB` : null],
        ["Analysis time limit", limits.analysis_timeout_s !== undefined ? `${fmtInt(limits.analysis_timeout_s)} s per model` : null],
        ["Largest model input", limits.max_input_elements !== undefined ? `${fmtInt(limits.max_input_elements)} elements` : null],
        ["Parallel analyses", limits.max_workers !== undefined ? fmtInt(limits.max_workers) : null],
        ["Model class uploads", yesNo(features.code_upload, "Allowed", "Disabled by the administrator")],
        ["Session", session.workspace === "private" ? `Private · cleared after ${fmtInt(session.idle_minutes || 30)} min idle` : "Shared"],
        session.lock && session.can_unlock ? ["Lock", yesNo(session.unlocked, "Unlocked", "Locked")] : null,
        ["API documentation", yesNo(features.api_docs, "Available", "Disabled")],
      ]}
    />
  </${Details}>`;
}

export default function SettingsPage() {
  const { info, infoError, ready, refreshInfo } = useApp();
  return html`<${PageHeader} title="Settings" />
    <div class="stack gap-16" style="max-width:880px">
      <${AppearanceCard} />
      ${!ready
        ? html`<${Loading} label="Loading the server information…" />`
        : infoError && !info
          ? html`<${ErrorPanel} title="The server information is not available" error=${infoError} onRetry=${refreshInfo} />`
          : html`<${ProfileCard} /><${EngineCard} /><${AboutCard} />`}
    </div>`;
}
