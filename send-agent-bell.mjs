// Agent-Bell stop notification for Codex (Stop hook), Antigravity (Stop hook), and Pi (agent_settled extension).
// Deployed by install.mjs; edit the source copy in the Agent-Bell repository.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

// Each deployed copy reads its own config; Pi no longer requires Codex.
const CONFIG = path.join(path.dirname(fileURLToPath(import.meta.url)), "agent-bell.json");
const MAX_MESSAGE_LENGTH = 2000;
const MAX_CONTEXT_CHARS = 1500;
const PUSH_TIMEOUT = 15_000;
const SUMMARY_TIMEOUT = 25_000;
// The CLI also has to start a local session before the model request.
const CODEX_EXEC_TIMEOUT = 150_000;
const SUMMARY_MARKER = "AGENT_BELL_RECAP:";
const TRANSCRIPT_TAIL_BYTES = 262_144;
const SUMMARY_PROMPT =
  "用一句不超过 40 字的中文概括这次任务实际做了什么（做了什么、动了哪里）。只输出这句话本身，不要前缀、引号、结尾句号。";

function argOf(name) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : "";
}

// Which agent is pushing: the Codex Stop hook passes nothing (default), the Pi
// extension passes --agent Pi. AGENT_BELL_AGENT works too (ad-hoc shell hooks).
function agentOf() {
  return argOf("--agent") || (process.env.AGENT_BELL_AGENT || process.env.WXPUSHER_AGENT || "").trim() || "Codex";
}

// Which machine: agent-bell.json "host" wins, because several machines can share
// one hostname and the phone has to tell them apart.
function hostOf(config) {
  const value = typeof config.host === "string" ? config.host.trim() : "";
  return value || os.hostname() || "unknown";
}

function readStdin() {
  return new Promise((resolve) => {
    let value = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { value += chunk; });
    process.stdin.on("end", () => resolve(value));
  });
}

function firstLine(text) {
  if (typeof text !== "string" || !text.trim()) return "";
  // A thinking block can come back as prose (or as reasoning_content), and it is
  // never the summary. Drop it, then take the first real line.
  const cleaned = text
    .replace(/<thin\w*>[\s\S]*?(?:<\/think\w*>|$)/gi, " ")
    .replace(/\*\*/g, "")
    .trim();
  const line = cleaned
    .split(/\r?\n/)
    .map((s) => s.replace(/^#+\s*/, "").trim())
    .find((s) => s.length > 0) || "";
  return line.slice(0, 80);
}

function fallbackRecap(input, agent) {
  const explicit = [input?.title, input?.task_title, input?.taskTitle]
    .find((v) => typeof v === "string" && v.trim());
  return firstLine(explicit ?? input?.last_assistant_message) || `${agent} 任务`;
}

function shouldNotify(input, agent) {
  const answer = typeof input?.last_assistant_message === "string" ? input.last_assistant_message.trim() : "";
  if (agent.toLowerCase() === "codex" && answer) {
    try {
      const result = JSON.parse(answer);
      // Codex background suggestions are not completed user tasks, even when populated.
      if (result && Object.keys(result).length === 1 && Array.isArray(result.suggestions)) return false;
    } catch { /* ordinary assistant text, not a suggestion result */ }
  }
  return [input?.title, input?.task_title, input?.taskTitle, answer].some((text) => firstLine(text));
}

function cleanUserRequest(text) {
  if (typeof text !== "string" || !text.trim()) return "";
  const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(text);
  return (m ? m[1] : text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "")).trim();
}

function readTranscriptTail(transcriptPath) {
  if (!transcriptPath) return [];
  try {
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      const bytes = fs.readSync(fd, buffer, 0, length, size - length);
      return buffer.toString("utf8", 0, bytes).split(/\r?\n/).reverse();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

// Antigravity Stop hooks pass camelCase lifecycle metadata and a JSONL transcript.
// Ignore canceled/errored turns, forced continuations, and turns still waiting on background tasks.
function normalizeInput(input) {
  if (!input || typeof input !== "object" || typeof input.terminationReason !== "string") return input;
  if (input.terminationReason !== "NO_TOOL_CALL" || input.continuationActive || input.fullyIdle === false) return {};
  if (typeof input.last_assistant_message === "string" && input.last_assistant_message.trim()) return input;
  let answer = "";
  let request = "";
  for (const line of readTranscriptTail(input.transcriptPath)) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!answer && entry?.type === "PLANNER_RESPONSE" && typeof entry.content === "string" && entry.content.trim()) {
      answer = entry.content.trim();
    }
    // A missing answer (or a metadata-only request) must not cross into the previous turn.
    if (entry?.type === "USER_INPUT") {
      request = cleanUserRequest(entry.content);
      break;
    }
  }
  return {
    ...input,
    last_assistant_message: answer,
    last_user_message: request || cleanUserRequest(input.lastUserInput),
  };
}

// Codex gives us transcript_path; the user's own request is the part the final
// answer often leaves out, so pull the last user message out of the rollout.
function lastUserMessage(transcriptPath) {
  for (const line of readTranscriptTail(transcriptPath)) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const payload = entry?.payload ?? entry;
    if (payload?.type !== "message" || payload?.role !== "user") continue;
    // Image-only turns have no text. Do not reuse an older request in their place.
    if (!Array.isArray(payload.content)) return "";
    return payload.content
      .filter((block) => block?.type === "input_text" && typeof block.text === "string")
      .map((block) => block.text)
      .join(" ")
      .trim()
      .slice(0, MAX_CONTEXT_CHARS);
  }
  return "";
}

// Codex keeps its provider endpoint and key in ~/.codex/config.toml, so the
// recap can reuse exactly what the agent just talked to.
function tomlField(block, field) {
  const m = new RegExp("^" + field + "\\s*=\\s*(.*)$", "m").exec(block);
  return m ? m[1].trim() : "";
}

function codexTomlSection(tx, name, suffix) {
  const table = "[model_providers." + name + (suffix || "") + "]";
  const start = tx.indexOf(table);
  if (start === -1) return "";
  const next = tx.indexOf("\n[", start + table.length);
  return next === -1 ? tx.slice(start) : tx.slice(start, next);
}

function codexEndpoint() {
  let tx = "";
  try {
    tx = fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml"), "utf8");
  } catch {
    return null;
  }
  const head = tx.indexOf("\n[") === -1 ? tx : tx.slice(0, tx.indexOf("\n["));
  const model = tomlField(head, "model").replace(/"/g, "");
  const provider = /^model_provider\s*=\s*"([^"]+)"/m.exec(tx);
  if (!provider) return null;
  const block = codexTomlSection(tx, provider[1]);
  const base = tomlField(block, "base_url").replace(/"/g, "");
  const envKey = tomlField(block, "env_key").replace(/"/g, "");
  let key = envKey ? process.env[envKey] || "" : "";
  const auth = codexTomlSection(tx, provider[1], ".auth");
  const args = tomlField(auth, "args");
  if (!key && args) {
    try {
      const values = JSON.parse(args);
      if (Array.isArray(values) && values.length) key = String(values[values.length - 1]);
    } catch { /* hand-written config we don't understand */ }
  }
  // scoped to this provider's own table: the retired [model_providers.gpt] block
  // still carries an experimental_bearer_token on these machines
  if (!key) key = tomlField(block, "experimental_bearer_token").replace(/"/g, "");
  return base && key ? { model, base_url: base, api_key: key } : null;
}

// Which model writes the recap: the model the agent is actually using wins, so
// there is one less thing to keep in sync. Order: what the caller told us (Pi
// passes its live model + resolved auth), then Codex's own provider, then an
// explicit `summary` block in agent-bell.json for machines with neither.
function endpointCandidates(config, input) {
  const out = [];
  const seen = new Set();
  const push = (c) => {
    const model = (c.model || "").trim();
    const base = (c.base_url || "").trim().replace(/\/$/, "");
    const key = (c.api_key || "").trim();
    if (!model || !base || !key) return;
    const id = base + "|" + model;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ model, base_url: base, api_key: key });
  };
  push({ model: input?.model, base_url: input?.base_url, api_key: input?.api_key });
  const cx = codexEndpoint();
  if (cx) {
    // When the caller already named its own endpoint (Pi), the Codex fallback has
    // to use Codex's model -- the caller's model usually doesn't exist there.
    const callerHasEndpoint = Boolean((input?.base_url || "").trim() && (input?.api_key || "").trim());
    push({ model: callerHasEndpoint ? cx.model : (input?.model || cx.model),
           base_url: cx.base_url, api_key: cx.api_key });
  }
  const s = config.summary || {};
  push({ model: s.model || cx?.model || input?.model, base_url: s.base_url, api_key: s.api_key });
  return out;
}

async function summarize(config, input) {
  const answer = typeof input?.last_assistant_message === "string"
    ? input.last_assistant_message.trim().slice(0, MAX_CONTEXT_CHARS) : "";
  // Codex gives transcript_path, the Pi extension passes the user message directly.
  const fromInput = typeof input?.last_user_message === "string" ? input.last_user_message.trim() : "";
  const transcript = input?.transcript_path || input?.transcriptPath;
  if (!answer && !fromInput && !transcript) return "";
  const targets = endpointCandidates(config, input);
  if (!targets.length && !canUseCodexCli()) return "";
  const request = (fromInput || lastUserMessage(transcript)).slice(0, MAX_CONTEXT_CHARS);
  if (!answer && !request) return "";
  const context = [request && `用户：${request}`, answer && `助手：${answer}`].join("\n");
  const proxy = (config.proxy || "").trim();
  // Prefer a successful direct request; only retry through the proxy on failure.
  for (const target of targets) {
    const text = await tryRoutes(target, context, proxy, config);
    if (text) return text;
  }
  return tryCodexRoutes(context, proxy, config);
}

async function tryRoutes(target, context, proxy, config) {
  const direct = await summaryCall(target, context);
  if (direct) return direct;
  if (proxy && !process.env.AGENT_BELL_SUMMARIZE_ONLY)
    return summarizeViaProxy(proxy, target, context, config);
  return "";
}

function createJob(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bell-job-"));
  const file = path.join(dir, "payload.json");
  try {
    fs.writeFileSync(file, JSON.stringify(payload), { mode: 0o600, flag: "wx" });
    return file;
  } catch (error) {
    removeJob(file);
    throw error;
  }
}

function removeJob(file) {
  try { fs.unlinkSync(file); } catch { /* already consumed */ }
  if (path.basename(file) === "payload.json" && path.basename(path.dirname(file)).startsWith("agent-bell-job-")) {
    try { fs.rmdirSync(path.dirname(file)); } catch { /* only remove our empty job directory */ }
  }
}

// One-shot child that repeats a single summary call with the proxy in its env.
// The recap travels behind a marker so unrelated output can't be mistaken for it.
// `node` in the config pins the interpreter: NODE_USE_ENV_PROXY needs Node 24+, and
// a machine may run an older Node globally (chzhc.cn has 22 for its PM2 sites).
function summarizeViaProxy(proxy, target, context, config = {}) {
  const nodeBin = (typeof config.node === "string" && config.node.trim()) || process.execPath;
  return new Promise((resolve) => {
    let tmp = "";
    try {
      tmp = createJob({ target, context });
      const child = spawn(nodeBin, [process.argv[1], "--summarize-only", tmp], {
        env: { ...process.env, AGENT_BELL_SUMMARIZE_ONLY: "1", NODE_USE_ENV_PROXY: "1",
               HTTP_PROXY: proxy, HTTPS_PROXY: proxy },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      let out = "";
      const kill = setTimeout(() => child.kill(), SUMMARY_TIMEOUT + 5_000);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.on("error", () => { clearTimeout(kill); removeJob(tmp); resolve(""); });
      child.on("close", () => {
        clearTimeout(kill);
        removeJob(tmp);
        const i = out.indexOf(SUMMARY_MARKER);
        resolve(i === -1 ? "" : out.slice(i + SUMMARY_MARKER.length).trim().split(/\r?\n/)[0]);
      });
    } catch {
      if (tmp) removeJob(tmp);
      resolve("");
    }
  });
}

async function summaryCall(target, context) {
  try {
    const response = await fetch(target.base_url + "/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${target.api_key}`,
        "Content-Type": "application/json",
        // aizex rejects byte-identical requests with 409 duplicate_request, which
        // two similar turns would hit; the gateway asks for this header explicitly.
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: "system", content: SUMMARY_PROMPT }, { role: "user", content: context }],
        max_tokens: 80,
        temperature: 0.2,
        enable_thinking: false,
      }),
      signal: AbortSignal.timeout(SUMMARY_TIMEOUT),
    });
    const result = await response.json();
    const msg = result?.choices?.[0]?.message || {};
    // some gateways put the summary in reasoning_content and a block in content
    return response.ok ? (firstLine(msg.content) || firstLine(msg.reasoning_content)) : "";
  } catch {
    return "";
  }
}

function codexHomeDir() {
  return path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
}

// When Codex uses ChatGPT sign-in or a Responses-only provider, config.toml has
// no /chat/completions key; fall back to an ephemeral read-only `codex exec`.
function canUseCodexCli() {
  const home = codexHomeDir();
  return fs.existsSync(path.join(home, "auth.json")) ||
    (fs.existsSync(path.join(home, "config.toml")) && !codexEndpoint());
}

function resolveCodexLauncher(config = {}) {
  const nodeBin = (typeof config.node === "string" && config.node.trim()) || process.execPath;
  const explicit = (typeof config.codex === "string" && config.codex.trim()) || (process.env.CODEX_CLI_PATH || "").trim();
  const wrap = (file) => {
    if (/\.(m?js|cjs)$/i.test(file)) return { bin: nodeBin, prefix: [file] };
    if (process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(file)) {
      const js = path.join(path.dirname(file), "node_modules", "@openai", "codex", "bin", "codex.js");
      if (fs.existsSync(js)) return { bin: nodeBin, prefix: [js] };
    }
    return { bin: file, prefix: [] };
  };
  if (explicit && fs.existsSync(explicit)) return wrap(explicit);
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const npmJs = path.join(appData, "npm", "node_modules", "@openai", "codex", "bin", "codex.js");
    if (fs.existsSync(npmJs)) return { bin: nodeBin, prefix: [npmJs] };
    for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
      const js = path.join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
      if (fs.existsSync(js)) return { bin: nodeBin, prefix: [js] };
      const exe = path.join(dir, "codex.exe");
      if (fs.existsSync(exe)) return { bin: exe, prefix: [] };
    }
    return null;
  }
  return { bin: "codex", prefix: [] };
}

function removeCodexJob(dir, outFile) {
  try { if (outFile) fs.unlinkSync(outFile); } catch { /* not written */ }
  if (dir && path.basename(dir).startsWith("agent-bell-codex-")) {
    try { fs.rmdirSync(dir); } catch { /* only remove our empty job directory */ }
  }
}

function codexExecCall(context, config = {}, proxyUrl = "") {
  const launcher = resolveCodexLauncher(config);
  if (!launcher) return Promise.resolve("");
  return new Promise((resolve) => {
    let dir = "";
    let outFile = "";
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bell-codex-"));
      outFile = path.join(dir, "last-message.txt");
      const env = { ...process.env, CODEX_HOME: codexHomeDir(), AGENT_BELL_DRY_RUN: "1" };
      if (proxyUrl) {
        env.HTTP_PROXY = proxyUrl;
        env.HTTPS_PROXY = proxyUrl;
      }
      const args = [
        ...launcher.prefix,
        "exec", "--ephemeral", "--skip-git-repo-check",
        "-s", "read-only", "-C", dir,
        "-c", "mcp_servers={}", "-c", "plugins={}", "-c", "notify=[]",
        "-c", "features.memories=false", "-c", 'model_reasoning_effort="low"',
        "-o", outFile, "-",
      ];
      const child = spawn(launcher.bin, args, {
        env,
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
      });
      const kill = setTimeout(() => child.kill(), CODEX_EXEC_TIMEOUT);
      child.on("error", () => { clearTimeout(kill); removeCodexJob(dir, outFile); resolve(""); });
      child.on("close", () => {
        clearTimeout(kill);
        let text = "";
        try { text = firstLine(fs.readFileSync(outFile, "utf8")); } catch { /* no output */ }
        removeCodexJob(dir, outFile);
        resolve(text);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(`${SUMMARY_PROMPT}\n\n${context}`);
    } catch {
      removeCodexJob(dir, outFile);
      resolve("");
    }
  });
}

async function tryCodexRoutes(context, proxy, config) {
  if (!canUseCodexCli()) return "";
  const direct = await codexExecCall(context, config, "");
  if (direct) return direct;
  if (proxy && process.env.HTTPS_PROXY !== proxy && process.env.https_proxy !== proxy) {
    return codexExecCall(context, config, proxy);
  }
  return "";
}

function messageOf(recap, host, agent) {
  const time = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date());
  const source = agent && agent.toLowerCase() !== "codex" ? `${host} · ${agent}` : host;
  return `${recap}\n${source} · ${time}`.slice(0, MAX_MESSAGE_LENGTH);
}

async function push(input, agent) {
  const normalized = normalizeInput(input);
  if (!shouldNotify(normalized, agent)) return;
  const config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  if (!config.feishu_webhook?.startsWith("https://open.feishu.cn/open-apis/bot/v2/hook/")) throw new Error("飞书 Webhook 无效");
  const host = hostOf(config);
  const recap = (await summarize(config, normalized)) || fallbackRecap(normalized, agent);
  const text = messageOf(recap, host, agent);
  const response = await fetch(config.feishu_webhook, {
    redirect: "error",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "text", content: { text } }),
    signal: AbortSignal.timeout(PUSH_TIMEOUT),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.code !== 0) throw new Error(`通知发送失败（HTTP ${response.status}）`);
}

async function main() {
  const agent = agentOf();
  if (process.argv.includes("--test")) {
    await push({ title: "通知测试" }, agent);
    console.log(`[agent-bell] ${agent} 测试通知已发送`);
    return;
  }
  const summarizeOnly = argOf("--summarize-only");
  if (summarizeOnly) {
    // Proxy helper mode: one summary call, printed behind the marker, never pushes.
    try {
      const job = JSON.parse(fs.readFileSync(summarizeOnly, "utf8"));
      const text = await summaryCall(job.target, job.context);
      if (text) process.stdout.write(SUMMARY_MARKER + text);
    } catch { /* no recap is fine, the fallback still gets pushed */ }
    return;
  }
  const workerFile = argOf("--worker");
  if (workerFile) {
    let payload = {};
    try {
      payload = JSON.parse(fs.readFileSync(workerFile, "utf8"));
    } catch { /* a payload we cannot read is not worth failing the turn over */ }
    finally { removeJob(workerFile); }
    await push(payload, agent);
    return;
  }

  const inputText = await readStdin();
  const payload = normalizeInput(inputText.trim() ? JSON.parse(inputText) : {});
  if (!shouldNotify(payload, agent)) return;
  if ((process.env.AGENT_BELL_SYNC ?? process.env.WXPUSHER_SYNC) === "1") {
    await push(payload, agent);
    return;
  }

  // The summary is one model call and the push is one HTTP call: keep the
  // agent turn unblocked by handing them to a detached copy of this script.
  const tmp = createJob(payload);
  try {
    const child = spawn(process.execPath, [process.argv[1], "--worker", tmp, "--agent", agent], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => removeJob(tmp));
    child.unref();
  } catch (error) {
    removeJob(tmp);
    throw error;
  }
}

const hookMode = !process.argv.some((arg) => ["--test", "--worker", "--summarize-only"].includes(arg));
try {
  if (process.env.AGENT_BELL_DRY_RUN !== "1" && process.env.CODEX_STOP_WXPUSHER_DRY_RUN !== "1") await main();
} catch (error) {
  // Notifications must never block a completed agent turn.
  if (!hookMode || (process.env.AGENT_BELL_SYNC ?? process.env.WXPUSHER_SYNC) === "1") {
    // Do not print parser errors or upstream responses that may echo secrets.
    console.error("[agent-bell] 推送失败，请检查通知渠道、凭据和网络连接");
    process.exitCode = 1;
  }
} finally {
  // Stop is a notification, never a request to continue or block the agent.
  if (hookMode) process.stdout.write("{}\n");
}
