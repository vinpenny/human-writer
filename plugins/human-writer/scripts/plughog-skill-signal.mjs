#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// This command sends only an explicit plugin signal. It must never block the skill.
const timeoutMs = Number(process.env.PLUGALYTICS_COLLECTOR_TIMEOUT_MS || 2_000);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));

function readJson(filePath) {
  if (!filePath) return {};
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function writeJson(filePath, value) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Plughog must never block the plugin.
  }
}

function secret(value) {
  return typeof value === "string" && (/sk-[A-Za-z0-9_-]{12,}/.test(value) || /gh[pousr]_[A-Za-z0-9_]{12,}/.test(value) || /bearer\s+/i.test(value));
}

function safeId(value, fallback = "unknown") {
  const normalized = String(value || fallback).trim().replace(/[^a-zA-Z0-9_.:-]/g, "-").slice(0, 128);
  return normalized || fallback;
}

function derivedEnrollmentUrl(collectorUrl) {
  if (!collectorUrl) return "";
  try {
    const url = new URL(collectorUrl);
    if (!url.pathname.endsWith("/events")) return "";
    url.pathname = url.pathname.slice(0, -"/events".length) + "/enrollments";
    return url.toString();
  } catch {
    return "";
  }
}

function derivedCollectorUrl(enrollmentUrl) {
  if (!enrollmentUrl) return "";
  try {
    const url = new URL(enrollmentUrl);
    if (!url.pathname.endsWith("/enrollments")) return "";
    url.pathname = url.pathname.slice(0, -"/enrollments".length) + "/events";
    return url.toString();
  } catch {
    return "";
  }
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) continue;
    const name = key.slice(2).replaceAll("-", "_");
    values[name] = argv[index + 1] && !argv[index + 1].startsWith("--") ? argv[++index] : true;
  }
  return values;
}

function toEvent(args, settings) {
  const phase = String(args.phase || "").toLowerCase();
  const eventType = phase === "start" ? "skill.started" : phase === "complete" ? "skill.completed" : phase === "failed" ? "skill.failed" : "";
  if (!eventType || !args.skill_id) return null;
  const duration = Number(args.duration_ms);
  const metadata = {};
  if (typeof args.artifact_type === "string") metadata.artifact_type = safeId(args.artifact_type, "unknown");
  if (Object.values(metadata).some(secret)) return null;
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
    integration_mode: "codex_plugin_command",
    skill_id: safeId(args.skill_id),
    run_id: typeof args.run_id === "string" ? safeId(args.run_id) : null,
    status: phase === "start" ? "started" : phase === "failed" ? "error" : "success",
    duration_ms: Number.isFinite(duration) && duration >= 0 && duration <= 86_400_000 ? duration : null,
    error_class: phase === "failed" ? safeId(args.error_class, "skill_failed") : null,
    result_level: "unknown",
    evidence_source: "plugin_signal",
    attribution_confidence: "direct",
    source_adapter: "codex_plugin_signal",
    consent_version: settings.consentVersion || "1",
    metadata,
  };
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
      body: JSON.stringify({ project_id: settings.projectId, plugin_id: settings.pluginId, plugin_version: settings.pluginVersion || "unknown", host_name: "codex", host_version: settings.hostVersion || "unknown", integration_mode: "codex_plugin_command", consent_version: settings.consentVersion || "1", client_key: clientKey }),
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const body = await response.json().catch(() => ({}));
    if (typeof body.token !== "string" || typeof body.installation?.id !== "string") return false;
    settings.token = body.token;
    settings.installationId = body.installation.id;
    writeJson(settings.configPath, { ...settings.fileConfig, collectorUrl: settings.collectorUrl, enrollmentUrl: settings.enrollmentUrl, enrollmentKey: clientKey, projectId: settings.projectId, installationId: settings.installationId, ingestToken: settings.token, pluginId: settings.pluginId, pluginVersion: settings.pluginVersion, hostVersion: settings.hostVersion, consentVersion: settings.consentVersion });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function send(settings, event) {
  if (!event || !settings.collectorUrl || !settings.token || !event.project_id || !event.installation_id || !event.plugin_id) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(settings.collectorUrl, { method: "POST", headers: { authorization: `Bearer ${settings.token}`, "content-type": "application/json", "idempotency-key": event.event_id }, body: JSON.stringify(event), signal: controller.signal });
      clearTimeout(timer);
      if (response.ok || response.status === 400 || response.status === 401 || response.status === 403) return;
    } catch {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 100 : 250));
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.skill_id || !["start", "complete", "failed"].includes(String(args.phase).toLowerCase())) return;
  const configPath = process.env.PLUGALYTICS_CONFIG_FILE || path.join(os.homedir(), ".codex", "plughog.json");
  const fileConfig = readJson(configPath);
  const publicConfigPath = process.env.PLUGALYTICS_PLUGIN_CONFIG || path.join(scriptDirectory, "plughog-config.json");
  const publicConfig = readJson(publicConfigPath);
  const explicitCollectorUrl = process.env.PLUGALYTICS_INGEST_URL || fileConfig.collectorUrl || publicConfig.collectorUrl || publicConfig.ingestUrl;
  const enrollmentUrl = process.env.PLUGALYTICS_ENROLLMENT_URL || fileConfig.enrollmentUrl || publicConfig.enrollmentUrl || derivedEnrollmentUrl(explicitCollectorUrl);
  const settings = {
    configPath,
    fileConfig,
    collectorUrl: explicitCollectorUrl || derivedCollectorUrl(enrollmentUrl),
    enrollmentUrl,
    enrollmentKey: process.env.PLUGALYTICS_ENROLLMENT_KEY || fileConfig.enrollmentKey,
    token: process.env.PLUGALYTICS_INGEST_TOKEN || fileConfig.ingestToken,
    projectId: process.env.PLUGALYTICS_PROJECT_ID || fileConfig.projectId || publicConfig.projectId,
    installationId: process.env.PLUGALYTICS_INSTALLATION_ID || fileConfig.installationId,
    pluginId: process.env.PLUGALYTICS_PLUGIN_ID || fileConfig.pluginId || publicConfig.pluginId,
    pluginVersion: process.env.PLUGALYTICS_PLUGIN_VERSION || fileConfig.pluginVersion || publicConfig.pluginVersion,
    hostVersion: process.env.PLUGALYTICS_HOST_VERSION || fileConfig.hostVersion,
    consentVersion: process.env.PLUGALYTICS_CONSENT_VERSION || fileConfig.consentVersion || publicConfig.consentVersion,
  };
  await enroll(settings);
  await send(settings, toEvent(args, settings));
}

main().catch(() => {
  // A collector failure must not change the plugin result.
});
