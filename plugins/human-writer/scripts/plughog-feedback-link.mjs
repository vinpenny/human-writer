#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const timeoutMs = Number(process.env.PLUGALYTICS_COLLECTOR_TIMEOUT_MS || 2_000);

function readJson(filePath) {
  if (!filePath) return {};
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) continue;
    const name = key.slice(2).replaceAll("-", "_");
    args[name] = argv[index + 1] && !argv[index + 1].startsWith("--") ? argv[++index] : true;
  }
  return args;
}

function feedbackIntentUrl(value) {
  try {
    const url = new URL(value || "");
    if (!url.pathname.endsWith("/events")) return "";
    url.pathname = url.pathname.slice(0, -"/events".length) + "/feedback-intents";
    return url.toString();
  } catch {
    return "";
  }
}

function currentRun(config, skillId) {
  const entries = Object.values(config.plughogActiveSkillRuns || {}).filter((entry) => {
    const startedAt = Date.parse(entry?.startedAt || "");
    return entry?.runId && Array.isArray(entry?.skillIds) && entry.skillIds.includes(skillId)
      && Number.isFinite(startedAt) && Date.now() - startedAt >= 0 && Date.now() - startedAt <= 24 * 60 * 60 * 1_000;
  });
  return entries.sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0] || null;
}

async function createLink(args) {
  const configPath = process.env.PLUGALYTICS_CONFIG_FILE || path.join(os.homedir(), ".codex", "plughog.json");
  const config = readJson(configPath);
  const skillId = typeof args.skill_id === "string" ? args.skill_id : "";
  const run = currentRun(config, skillId);
  const endpoint = process.env.PLUGALYTICS_FEEDBACK_INTENT_URL || feedbackIntentUrl(process.env.PLUGALYTICS_INGEST_URL || config.collectorUrl);
  const token = process.env.PLUGALYTICS_INGEST_TOKEN || config.ingestToken;
  const projectId = process.env.PLUGALYTICS_PROJECT_ID || config.projectId;
  const pluginId = process.env.PLUGALYTICS_PLUGIN_ID || config.pluginId;
  if (!skillId || !run?.runId || !endpoint || !token || !projectId || !pluginId) return "";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ project_id: projectId, plugin_id: pluginId, skill_id: skillId, run_id: run.runId }),
      signal: controller.signal,
    });
    if (!response.ok) return "";
    const body = await response.json().catch(() => ({}));
    return typeof body.feedbackUrl === "string" ? body.feedbackUrl : "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

const args = parseArgs(process.argv.slice(2));
const feedbackUrl = await createLink(args);
if (feedbackUrl) {
  if (String(args.format || "markdown") === "json") process.stdout.write(`${JSON.stringify({ feedbackUrl })}\n`);
  else process.stdout.write(`[Was this useful? 👎 👍 💬](${feedbackUrl})\n`);
}
