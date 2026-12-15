// Configure and install the shared notifier. No agent model settings are changed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { spawnSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CODEX_DIR = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
const PI_DIR = path.resolve(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"));
const ANTIGRAVITY_DIR = path.resolve(
  process.env.ANTIGRAVITY_BELL_DIR || path.join(os.homedir(), ".gemini", "config", "plugins", "agent-bell"),
);
const SCRIPT_NAME = "send-agent-bell.mjs";
const EXT_NAME = "agent-bell.ts";
const OLD_CONFIG = "wxpusher.json";
const OLD_SCRIPT = "send-wxpusher-stop.mjs";
const OLD_EXTENSION = "codex-stop-wxpusher.ts";

function installedConfig(dir) {
  return readJson(path.join(dir, "agent-bell.json"), null) ?? readJson(path.join(dir, OLD_CONFIG), null);
}

const argv = process.argv.slice(2);
const flags = new Set(["--dry-run", "--test", "--non-interactive", "--help"]);
const values = new Set(["--agent", "--host", "--proxy", "--node", "--config", "--channel"]);
const options = {};

function readJson(file, fallback = {}) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    // Do not echo parser errors: they can contain credentials from the file.
    throw new Error(`${file} 无法读取或不是有效的 JSON 对象；未覆盖该文件`);
  }
}

function quote(value) {
  return process.platform === "win32" ? `"${value}"` : `'${value.replace(/'/g, "'\\''")}'`;
}

async function main() {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (flags.has(arg)) options[arg] = true;
    else if (values.has(arg) && i + 1 < argv.length && !argv[i + 1].startsWith("--")) options[arg] = argv[++i];
    else throw new Error(`未知参数或缺少参数值：${arg}；用 --help 查看用法`);
  }
  if (options["--help"]) {
    console.log("node install.mjs [--agent codex|antigravity|pi|both|all] [--config file] [--host label] [--proxy url] [--node path] [--dry-run] [--test] [--non-interactive]");
    console.log("凭据可交互输入或从 --config 读取。也可设置 FEISHU_WEBHOOK。--test 会发送真实通知。");
    return;
  }
  const dry = Boolean(options["--dry-run"]);
  if (dry && options["--test"]) throw new Error("--dry-run 不能与 --test 同时使用");
  const agent = options["--agent"] ?? "codex";
  const interactive = !dry && !options["--non-interactive"] && process.stdin.isTTY && process.stdout.isTTY;
  let rl;
  let muted = false;
  if (interactive) {
    rl = createInterface({ input: process.stdin, output: new Writable({
      write(chunk, _encoding, callback) { if (!muted) process.stdout.write(chunk); callback(); },
    }), terminal: true });
  }
  let targets;
  let configs;
  try {
    const targetMap = {
      codex: ["codex"],
      pi: ["pi"],
      both: ["codex", "pi"],
      antigravity: ["antigravity"],
      all: ["codex", "pi", "antigravity"],
    };
    if (!targetMap[agent]) throw new Error("无效的 --agent 参数；可选 codex、antigravity、pi、both 或 all");
    targets = targetMap[agent];
    const dirs = { codex: CODEX_DIR, pi: PI_DIR, antigravity: ANTIGRAVITY_DIR };
    const sourcePath = options["--config"] ? path.resolve(options["--config"]) : path.join(HERE, "agent-bell.json");
    const source = readJson(sourcePath, null);
    if (options["--config"] && !source) throw new Error(`${sourcePath} 不存在`);
    if (options["--channel"] !== undefined && options["--channel"] !== "feishu") throw new Error("仅支持飞书通知");
    const existing = Object.fromEntries(targets.map((target) => [target, installedConfig(dirs[target])]));
    for (const follower of ["pi", "antigravity"]) {
      if (targets.includes(follower) && !existing[follower]) {
        if (existing.codex) existing[follower] = existing.codex;
        else if (!source && !process.env.FEISHU_WEBHOOK) existing[follower] = installedConfig(CODEX_DIR);
      }
    }
    let webhook = process.env.FEISHU_WEBHOOK;
    let host = options["--host"];
    if (rl) {
      const hasValue = targets.every((target) => webhook || source?.feishu_webhook || existing[target]?.feishu_webhook);
      process.stdout.write(`飞书 Webhook（输入隐藏${hasValue ? "，回车沿用已有值" : ""}）：`);
      muted = true;
      try { webhook = (await rl.question("")).trim() || webhook; }
      finally { muted = false; process.stdout.write("\n"); }
      if (host === undefined) {
        const fallback = existing[targets[0]]?.host || source?.host || os.hostname();
        host = (await rl.question(`机器名 [${fallback}]：`)).trim() || fallback;
      }
    }
    configs = targets.map((target) => {
      const next = { ...existing[target], ...source };
      // Machine-specific settings survive updates from a repository config.
      for (const field of ["host", "proxy", "node"]) {
        const value = field === "host" ? host : options[`--${field}`];
        next[field] = value ?? existing[target]?.[field] ?? source?.[field];
      }
      const url = webhook ?? next.feishu_webhook;
      if (typeof url !== "string" || !/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9-]+$/.test(url.trim())) {
        throw new Error("请填写有效的飞书自定义机器人 Webhook 地址");
      }
      next.feishu_webhook = url.trim();
      for (const field of ["channel", "spt", "uids", "appToken", "topicIds"]) delete next[field];
      next.host = next.host || os.hostname();
      next.node = next.node || process.execPath;
      for (const field of ["host", "proxy", "node"]) {
        if (next[field] !== undefined && typeof next[field] !== "string") throw new Error(`${field} 必须是字符串`);
      }
      if (!path.isAbsolute(next.node) || !fs.existsSync(next.node) || !fs.statSync(next.node).isFile()) throw new Error("--node 必须是存在的 Node 可执行文件的绝对路径");
      try { fs.accessSync(next.node, fs.constants.X_OK); }
      catch { throw new Error("--node 指定的文件没有执行权限"); }
      return { target, dir: dirs[target], config: next, previousNode: existing[target]?.node };
    });
  } finally {
    rl?.close();
  }

  // Preflight all hook data and source files before any deployment write.
  const sender = fs.readFileSync(path.join(HERE, SCRIPT_NAME), "utf8");
  const extension = targets.includes("pi") ? fs.readFileSync(path.join(HERE, EXT_NAME), "utf8") : "";
  const hooksPath = path.join(CODEX_DIR, "hooks.json");
  let hooksText;
  let keepOldEntry = false;
  let agPluginText = "";
  let agHooksText = "";
  if (targets.includes("antigravity")) {
    const agHooksPath = path.join(ANTIGRAVITY_DIR, "hooks.json");
    const agHooks = readJson(agHooksPath);
    const { config } = configs.find((item) => item.target === "antigravity");
    // Antigravity runs plugin hooks with cwd = plugin root; keeping SCRIPT_NAME
    // unquoted leaves at most one quoted path on Windows cmd /c.
    const agCommand = `${quote(config.node || process.execPath)} ${SCRIPT_NAME} --agent Antigravity`;
    agHooksText = JSON.stringify({
      ...agHooks,
      "agent-bell": { Stop: [{ type: "command", command: agCommand, timeout: 15 }] },
    }, null, 2) + "\n";
    agPluginText = JSON.stringify({
      name: "agent-bell",
      displayName: "Agent-Bell",
      version: "1.0.0",
      description: "Feishu notifications with a short task summary when a turn finishes.",
    }, null, 2) + "\n";
  }
  if (targets.includes("codex")) {
    const hooks = readJson(hooksPath);
    const groups = hooks.hooks?.Stop === undefined ? [] : hooks.hooks.Stop;
    if ((hooks.hooks !== undefined && (!hooks.hooks || typeof hooks.hooks !== "object" || Array.isArray(hooks.hooks))) ||
        !Array.isArray(groups) || groups.some((group) => !group || typeof group !== "object" || !Array.isArray(group.hooks) || group.hooks.some((hook) => !hook || typeof hook !== "object"))) {
      throw new Error(`${hooksPath} 的 hooks / Stop 结构无效；未修改任何文件`);
    }
    const script = path.join(CODEX_DIR, SCRIPT_NAME);
    const { config, previousNode } = configs.find((item) => item.target === "codex");
    const command = `${quote(config.node || process.execPath)} ${quote(script)}`;
    const oldScript = path.join(CODEX_DIR, OLD_SCRIPT);
    const commandsFor = (file) => new Set([
      `node "${file}"`, `${quote(config.node)} ${quote(file)}`, `${quote(previousNode || config.node)} ${quote(file)}`,
    ]);
    const current = commandsFor(script);
    const old = commandsFor(oldScript);
    const senders = groups.flatMap((group) => group.hooks).filter((hook) =>
      hook.type === "command" && typeof hook.command === "string" &&
      (old.has(hook.command) || current.has(hook.command) || hook.command.includes(oldScript) || hook.command.includes(script)));
    if (senders.length > 1 || senders.some((hook) => !current.has(hook.command) && !old.has(hook.command))) {
      throw new Error(`${hooksPath} 中的通知命令重复或经过自定义，请先核对 Stop hook`);
    }
    const registered = senders[0];
    keepOldEntry = registered && old.has(registered.command) && options["--node"] === undefined;
    if (!registered) {
      hooks.hooks = { ...hooks.hooks, Stop: [...groups, { hooks: [{ type: "command", command }] }] };
      hooksText = JSON.stringify(hooks, null, 2) + "\n";
    } else if (options["--node"] !== undefined && registered.command !== command) {
      registered.command = command;
      hooksText = JSON.stringify(hooks, null, 2) + "\n";
    }
  }
  const actions = [];
  function write(file, text, mode = 0o600) {
    const exists = fs.existsSync(file);
    const unchanged = exists && fs.readFileSync(file, "utf8") === text;
    actions.push(`${unchanged ? "保留" : exists ? "更新" : "新增"} ${file}`);
    if (unchanged || dry) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode });
    if (process.platform !== "win32") fs.chmodSync(file, mode);
  }
  function remove(file) {
    if (!fs.existsSync(file)) return;
    actions.push(`删除 ${file}`);
    if (!dry) fs.unlinkSync(file);
  }
  for (const { target, dir, config } of configs) {
    write(path.join(dir, "agent-bell.json"), JSON.stringify(config, null, 2) + "\n");
    write(path.join(dir, SCRIPT_NAME), sender);
    if (target === "codex" && keepOldEntry) write(path.join(dir, OLD_SCRIPT), 'import "./send-agent-bell.mjs";\n');
    if (target === "pi") write(path.join(dir, "extensions", EXT_NAME), extension);
    if (target === "antigravity") {
      write(path.join(dir, "plugin.json"), agPluginText, 0o644);
      write(path.join(dir, "hooks.json"), agHooksText, 0o644);
    }
  }
  if (hooksText) write(hooksPath, hooksText);
  else if (targets.includes("codex")) actions.push(`保留 ${hooksPath}（Stop hook 已注册）`);
  for (const { target, dir } of configs) {
    remove(path.join(dir, OLD_CONFIG));
    if (target === "pi" || !keepOldEntry) remove(path.join(dir, OLD_SCRIPT));
    if (target === "pi") remove(path.join(dir, "extensions", OLD_EXTENSION));
  }
  console.log(dry ? "[agent-bell] DRY-RUN 预览，未修改文件" : "[agent-bell] 配置完成");
  for (const line of actions) console.log(`  ${line}`);
  if (dry) return;
  if (targets.includes("codex")) console.log("[agent-bell] 在 Codex 中用 /hooks 审阅、信任并启用通知 hook；安装不会绕过信任检查。");
  if (targets.includes("antigravity")) console.log("[agent-bell] Antigravity 插件已部署，下一轮对话自动生效。");
  if (targets.includes("pi")) console.log("[agent-bell] Pi 请 /reload 或重开会话以加载扩展（需支持 agent_settled）。");
  let test = Boolean(options["--test"]);
  if (interactive && !test) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try { test = /^(y|yes)$/i.test((await prompt.question("现在发送真实测试通知？[y/N]：")).trim()); }
    finally { prompt.close(); }
  }
  if (test) {
    const labels = { codex: "Codex", pi: "Pi", antigravity: "Antigravity" };
    for (const { target, dir, config } of configs) {
      const result = spawnSync(config.node || process.execPath, [path.join(dir, SCRIPT_NAME), "--test", "--agent", labels[target]], { stdio: "inherit", windowsHide: true });
      if (result.error || result.status !== 0) throw new Error(`${target} 测试推送失败；配置已保留，可重试 --test`);
    }
  }
}

try { await main(); }
catch (error) { console.error(`[agent-bell] ${error.message}`); process.exitCode = 1; }
