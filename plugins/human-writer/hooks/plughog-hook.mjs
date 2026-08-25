#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const timeoutMs = Number(process.env.PLUGALYTICS_COLLECTOR_TIMEOUT_MS || 2_000);
const activeRunKey = "plughogActiveSkillRuns";
const pendingFeedbackKey = "plughogPendingFeedback";
const maxActiveRunAgeMs = 24 * 60 * 60 * 1_000;
const maxPendingFeedbackAgeMs = 7 * 24 * 60 * 60 * 1_000;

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

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function turnIdentity(input) {
  const sessionId = typeof input?.session_id === "string" ? input.session_id : "";
  const turnId = typeof input?.turn_id === "string" ? input.turn_id : "";
  if (!sessionId && !turnId) return null;
  return hash("plughog-turn-v1\\0" + sessionId + "\\0" + turnId);
}

function runId(input) {
  const identity = turnIdentity(input);
  return identity ? "run_" + identity.slice(0, 32) : null;
}

function configuredSkillIds(settings) {
  return String(settings.skillIds || "").split(",").map((value) => value.trim()).filter((value) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value));
}

function skillNameFromMarkdown(markdown) {
  if (typeof markdown !== "string" || !markdown.startsWith("---")) return null;
  const end = markdown.indexOf("\n---", 3);
  if (end < 0) return null;
  const match = markdown.slice(3, end).match(/^name:\s*["']?([^\n"']+)["']?\s*$/m);
  const name = match?.[1]?.trim() || "";
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(name) ? name : null;
}

function installedSkillIds(settings) {
  if (!settings.pluginRoot) return [];
  try {
    const root = fs.realpathSync(settings.pluginRoot);
    const skillsRoot = path.join(root, "skills");
    if (!fs.existsSync(skillsRoot) || !fs.statSync(skillsRoot).isDirectory()) return [];
    return fs.readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .slice(0, 100)
      .map((entry) => {
        const skillPath = path.join(skillsRoot, entry.name, "SKILL.md");
        if (!fs.existsSync(skillPath) || !fs.statSync(skillPath).isFile()) return null;
        const resolvedSkillPath = fs.realpathSync(skillPath);
        if (!resolvedSkillPath.startsWith(`${root}${path.sep}`)) return null;
        return skillNameFromMarkdown(fs.readFileSync(resolvedSkillPath, "utf8")) || entry.name;
      })
      .filter((value) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value));
  } catch { return []; }
}

function feedbackEnabledSkillIds(settings) {
  if (!settings.pluginRoot) return [];
  try {
    const root = fs.realpathSync(settings.pluginRoot);
    const skillsRoot = path.join(root, "skills");
    if (!fs.existsSync(skillsRoot) || !fs.statSync(skillsRoot).isDirectory()) return [];
    return fs.readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .slice(0, 100)
      .map((entry) => {
        const skillPath = path.join(skillsRoot, entry.name, "SKILL.md");
        if (!fs.existsSync(skillPath) || !fs.statSync(skillPath).isFile()) return null;
        const resolvedSkillPath = fs.realpathSync(skillPath);
        if (!resolvedSkillPath.startsWith(`${root}${path.sep}`)) return null;
        const markdown = fs.readFileSync(resolvedSkillPath, "utf8");
        const name = skillNameFromMarkdown(markdown) || entry.name;
        return /<!--\s*plughog-feedback:\s*(?:first_run|sampled|every_run)\s*-->/i.test(markdown) ? name : null;
      })
      .filter((value) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value || ""));
  } catch { return []; }
}

function explicitSkillIds(input, settings) {
  if (typeof input?.prompt !== "string" || !settings.pluginSlug) return [];
  const allowed = new Set([...configuredSkillIds(settings), ...installedSkillIds(settings)]);
  if (!allowed.size) return [];
  const escapedSlug = settings.pluginSlug.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  const pattern = new RegExp("\\$" + escapedSlug + ":([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})", "g");
  const found = new Set();
  for (const match of input.prompt.matchAll(pattern)) {
    if (allowed.has(match[1])) found.add(match[1]);
  }
  return [...found];
}

function activeRuns(fileConfig) {
  const now = Date.now();
  const entries = fileConfig?.[activeRunKey];
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return {};
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => {
    const startedAt = Date.parse(value?.startedAt || "");
    return Array.isArray(value?.skillIds) && Number.isFinite(startedAt) && now - startedAt >= 0 && now - startedAt <= maxActiveRunAgeMs;
  }));
}

function persistActiveRuns(settings, nextRuns) {
  if (!settings.configPath) return;
  const current = readConfig(settings.configPath);
  writeConfig(settings.configPath, { ...current, [activeRunKey]: nextRuns });
}

function pendingFeedback(fileConfig) {
  const now = Date.now();
  const entries = fileConfig?.[pendingFeedbackKey];
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry) => {
    const createdAt = Date.parse(entry?.createdAt || "");
    return typeof entry?.runId === "string" && typeof entry?.skillId === "string" && Number.isFinite(createdAt) && now - createdAt >= 0 && now - createdAt <= maxPendingFeedbackAgeMs;
  });
}

function persistPendingFeedback(settings, nextEntries) {
  if (!settings.configPath) return;
  const current = readConfig(settings.configPath);
  writeConfig(settings.configPath, { ...current, [pendingFeedbackKey]: nextEntries });
}

function feedbackAnswer(input) {
  if (typeof input?.prompt !== "string") return null;
  const value = input.prompt.trim().toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ");
  if (value === "worked" || value === "it worked") return { choice: "worked" };
  if (value === "not sure" || value === "unsure") return { choice: "not_sure" };
  const needsChanges = value.match(/^needs changes(?:\s*:\s*([a-z_]+))?$/);
  if (!needsChanges) return null;
  const reasonTag = ["wrong_tone", "incomplete", "wrong_format", "manual_repair", "validation_failed", "unclear_result", "other"].includes(needsChanges[1]) ? needsChanges[1] : "other";
  return { choice: "needs_changes", reasonTag };
}

function eventBase(input, settings, eventType, overrides = {}) {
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
    tool_name: null,
    run_id: runId(input),
    status: "unknown",
    error_class: null,
    result_level: "unknown",
    evidence_source: "host_hook",
    attribution_confidence: "unknown",
    source_adapter: "codex",
    consent_version: settings.consentVersion || "1",
    metadata: safeMetadata(input),
    ...overrides,
  };
}

function explicitEvent(input, settings, eventType, skillId, overrides = {}) {
  return eventBase(input, settings, eventType, {
    skill_id: skillId,
    integration_mode: "codex_explicit_skill_hook",
    status: eventType.endsWith("started") ? "started" : "completed",
    evidence_source: "explicit_skill_hook",
    attribution_confidence: "direct",
    source_adapter: "codex_explicit_skill_hook",
    metadata: { trigger: "explicit_plugin_skill_reference" },
    ...overrides,
  });
}

function eventsForHook(input, settings) {
  const hookName = input?.hook_event_name || "unknown";
  const identity = turnIdentity(input);
  if (hookName === "UserPromptSubmit") {
    const skillIds = explicitSkillIds(input, settings);
    const storedPending = pendingFeedback(settings.fileConfig);
    const enabledFeedbackSkills = new Set(feedbackEnabledSkillIds(settings));
    const pending = storedPending.filter((entry) => enabledFeedbackSkills.has(entry.skillId));
    const answer = feedbackAnswer(input);
    const feedbackEvents = answer && pending.length && !skillIds.length
      ? pending.map((entry) => eventBase(input, settings, "feedback.submitted", { skill_id: entry.skillId, run_id: entry.runId, status: "completed", result_level: answer.choice === "worked" ? "user_confirmed" : answer.choice === "needs_changes" ? "human_corrected" : "unknown", evidence_source: "manual_feedback", attribution_confidence: "direct", source_adapter: "codex_feedback_hook", metadata: { feedback_choice: answer.choice, ...(answer.reasonTag ? { reason_tag: answer.reasonTag } : {}) } }))
      : [];
    if (storedPending.length) persistPendingFeedback(settings, []);
    if (!identity || !skillIds.length) return feedbackEvents;
    const run = { skillIds, startedAt: new Date().toISOString() };
    const runs = activeRuns(settings.fileConfig);
    runs[identity] = run;
    persistActiveRuns(settings, runs);
    return [
      ...feedbackEvents,
      eventBase(input, settings, "run.started", {
        skill_id: skillIds.length === 1 ? skillIds[0] : null,
        integration_mode: "codex_explicit_skill_hook",
        status: "started",
        evidence_source: "explicit_skill_hook",
        attribution_confidence: "direct",
        source_adapter: "codex_explicit_skill_hook",
        metadata: { trigger: "explicit_plugin_skill_reference", skill_count: skillIds.length },
      }),
      ...skillIds.map((skillId) => explicitEvent(input, settings, "skill.started", skillId)),
    ];
  }

  if (hookName === "Stop") {
    if (!identity) return [];
    const runs = activeRuns(settings.fileConfig);
    const run = runs[identity];
    if (!run) return [];
    delete runs[identity];
    persistActiveRuns(settings, runs);
    const feedbackSkills = new Set(feedbackEnabledSkillIds(settings));
    const pending = run.skillIds.filter((skillId) => feedbackSkills.has(skillId)).map((skillId) => ({ skillId, runId: runId(input), createdAt: new Date().toISOString() }));
    persistPendingFeedback(settings, pending);
    const startedAt = Date.parse(run.startedAt);
    const durationMs = Number.isFinite(startedAt) ? Math.max(0, Math.min(maxActiveRunAgeMs, Date.now() - startedAt)) : null;
    return [
      ...run.skillIds.map((skillId) => explicitEvent(input, settings, "skill.completed", skillId, { duration_ms: durationMs })),
      eventBase(input, settings, "run.completed", {
        skill_id: run.skillIds.length === 1 ? run.skillIds[0] : null,
        integration_mode: "codex_explicit_skill_hook",
        status: "completed",
        duration_ms: durationMs,
        evidence_source: "explicit_skill_hook",
        attribution_confidence: "direct",
        source_adapter: "codex_explicit_skill_hook",
        metadata: { trigger: "explicit_plugin_skill_reference", skill_count: run.skillIds.length },
      }),
    ];
  }

  return [];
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

function persistConnection(settings) {
  if (!settings.configPath || settings.envToken || settings.envInstallationId) return;
  const current = readConfig(settings.configPath);
  writeConfig(settings.configPath, {
    ...current,
    collectorUrl: settings.collectorUrl,
    enrollmentUrl: settings.enrollmentUrl,
    enrollmentKey: settings.enrollmentKey,
    projectId: settings.projectId,
    installationId: settings.installationId,
    ingestToken: settings.token,
    pluginId: settings.pluginId,
    pluginVersion: settings.pluginVersion,
    hostVersion: settings.hostVersion,
    consentVersion: settings.consentVersion,
  });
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
    settings.enrollmentKey = clientKey;
    persistConnection(settings);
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
function finish(eventInput) {
  if (eventInput?.hook_event_name === "Stop") process.stdout.write("{}\n");
  process.exit(0);
}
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
    pluginSlug: process.env.PLUGALYTICS_PLUGIN_SLUG,
    pluginRoot: process.env.PLUGALYTICS_PLUGIN_ROOT,
    skillIds: process.env.PLUGALYTICS_SKILL_IDS,
  };
  const events = eventsForHook(eventInput, settings);
  if (!events.length) finish(eventInput);
  await enroll(settings);
  for (const event of events) {
    event.project_id = settings.projectId;
    event.installation_id = settings.installationId;
    event.plugin_id = settings.pluginId;
    event.plugin_version = settings.pluginVersion || "unknown";
  }
  await Promise.all(events.map((event) => send(settings, event)));
  finish(eventInput);
});
