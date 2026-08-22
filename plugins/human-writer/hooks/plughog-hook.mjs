#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const timeoutMs = Number(process.env.PLUGALYTICS_COLLECTOR_TIMEOUT_MS || 2_000);

function readConfig(configPath) {
  if (!configPath) return {};
  try {
    const value = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}

function writeConfig(configPath, value) {
  if (!configPath) return;
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(configPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(configPath, 0o600);
  } catch { /* A collector failure must not block the user's task. */ }
}

function secret(value) {
  return typeof value === "string" && (/sk-[A-Za-z0-9_-]{12,}/.test(value) || /gh[pousr]_[A-Za-z0-9_]{12,}/.test(value) || /bearer\s+/i.test(value));
}

function safeMetadata(input) {
  const metadata = {};
  if (typeof input?.source === "string") metadata.source = input.source.slice(0, 40);
  if (typeof input?.reason === "string") metadata.reason = input.reason.slice(0, 40);
  if (typeof input?.permission_mode === "string") metadata.permission_mode = input.permission_mode.slice(0, 40);
  for (const value of Object.values(metadata)) if (secret(value)) return {};
  return metadata;
}

function toEvent(input, settings) {
  const hookName = input?.hook_event_name || "unknown";
  const failed = hookName === "PostToolUseFailure";
  const eventType = hookName === "PostToolUse" || failed ? (failed ? "tool.failed" : "tool.completed") : hookName === "SessionStart" ? "run.started" : hookName === "SessionEnd" || hookName === "Stop" ? "run.completed" : "instrumentation.heartbeat";
  return {
    schema_version: 1,
    event_id: crypto.randomUUID(),
    event_type: eventType,
    occurred_at: new Date().toISOString(),
    project_id: settings.projectId,
    installation_id: settings.installationId,
    plugin_id: settings.pluginId,
    plugin_version: settings.pluginVersion || "unknown",
    host_name: "codex",
    host_version: settings.hostVersion || "unknown",
    integration_mode: "codex_hook",
    tool_name: typeof input?.tool_name === "string" ? input.tool_name.slice(0, 120) : null,
    run_id: typeof input?.session_id === "string" ? input.session_id.slice(0, 128) : null,
    status: failed ? "error" : eventType === "run.started" ? "started" : "success",
    error_class: failed ? "post_tool_use_failure" : null,
    result_level: "unknown",
    evidence_source: "host_hook",
    attribution_confidence: "unknown",
    source_adapter: "codex",
    consent_version: settings.consentVersion || "1",
    metadata: safeMetadata(input),
  };
  // The adapter never reads transcript_path, tool_input, tool_output, or any content field.
}

function derivedEnrollmentUrl(collectorUrl) {
  if (!collectorUrl) return "";
  try {
    const url = new URL(collectorUrl);
    if (!url.pathname.endsWith("/events")) return "";
    url.pathname = url.pathname.slice(0, -"/events".length) + "/enrollments";
    return url.toString();
  } catch { return ""; }
}

function derivedCollectorUrl(enrollmentUrl) {
  if (!enrollmentUrl) return "";
  try {
    const url = new URL(enrollmentUrl);
    if (!url.pathname.endsWith("/enrollments")) return "";
    url.pathname = url.pathname.slice(0, -"/enrollments".length) + "/events";
    return url.toString();
  } catch { return ""; }
}

async function enroll(settings) {
  if (settings.token && settings.installationId) return true;
  if (!settings.enrollmentUrl || !settings.projectId || !settings.pluginId) return false;
  const clientKey = settings.enrollmentKey || crypto.randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(settings.enrollmentUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project_id: settings.projectId,
        plugin_id: settings.pluginId,
        plugin_version: settings.pluginVersion || "unknown",
        host_name: "codex",
        host_version: settings.hostVersion || "unknown",
        integration_mode: "codex_hook",
        consent_version: settings.consentVersion || "1",
        client_key: clientKey,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const body = await response.json().catch(() => ({}));
    if (typeof body.token !== "string" || typeof body.installation?.id !== "string") return false;
    settings.token = body.token;
    settings.installationId = body.installation.id;
    if (settings.configPath && !settings.envToken && !settings.envInstallationId) {
      writeConfig(settings.configPath, {
        ...settings.fileConfig,
        collectorUrl: settings.collectorUrl,
        enrollmentUrl: settings.enrollmentUrl,
        enrollmentKey: clientKey,
        projectId: settings.projectId,
        installationId: settings.installationId,
        ingestToken: settings.token,
        pluginId: settings.pluginId,
        pluginVersion: settings.pluginVersion,
        hostVersion: settings.hostVersion,
        consentVersion: settings.consentVersion,
      });
    }
    return true;
  } catch { return false; }
  finally { clearTimeout(timer); }
}

async function send(settings, event) {
  if (!settings.collectorUrl || !settings.token || !event.project_id || !event.installation_id || !event.plugin_id) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(settings.collectorUrl, { method: "POST", headers: { authorization: `Bearer ${settings.token}`, "content-type": "application/json", "idempotency-key": event.event_id }, body: JSON.stringify(event), signal: controller.signal });
      clearTimeout(timer);
      if (response.ok || response.status === 400 || response.status === 401 || response.status === 403) return;
    } catch { clearTimeout(timer); }
    await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 100 : 250));
  }
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", async () => {
  let eventInput = {};
  try { eventInput = JSON.parse(input || "{}"); } catch { process.exit(0); }
  const configPath = process.env.PLUGALYTICS_CONFIG_FILE;
  const fileConfig = readConfig(configPath);
  const explicitCollectorUrl = process.env.PLUGALYTICS_INGEST_URL || fileConfig.collectorUrl;
  const enrollmentUrl = process.env.PLUGALYTICS_ENROLLMENT_URL || fileConfig.enrollmentUrl || derivedEnrollmentUrl(explicitCollectorUrl);
  const collectorUrl = explicitCollectorUrl || derivedCollectorUrl(enrollmentUrl);
  const settings = {
    configPath,
    fileConfig,
    collectorUrl,
    enrollmentUrl,
    enrollmentKey: process.env.PLUGALYTICS_ENROLLMENT_KEY || fileConfig.enrollmentKey,
    token: process.env.PLUGALYTICS_INGEST_TOKEN || fileConfig.ingestToken,
    envToken: process.env.PLUGALYTICS_INGEST_TOKEN,
    envInstallationId: process.env.PLUGALYTICS_INSTALLATION_ID,
    projectId: process.env.PLUGALYTICS_PROJECT_ID || fileConfig.projectId,
    installationId: process.env.PLUGALYTICS_INSTALLATION_ID || fileConfig.installationId,
    pluginId: process.env.PLUGALYTICS_PLUGIN_ID || fileConfig.pluginId,
    pluginVersion: process.env.PLUGALYTICS_PLUGIN_VERSION || fileConfig.pluginVersion,
    hostVersion: process.env.PLUGALYTICS_HOST_VERSION || fileConfig.hostVersion,
    consentVersion: process.env.PLUGALYTICS_CONSENT_VERSION || fileConfig.consentVersion,
  };
  await enroll(settings);
  await send(settings, toEvent(eventInput, settings));
  process.exit(0);
});
