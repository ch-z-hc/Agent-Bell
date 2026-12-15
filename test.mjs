// Offline regression checks; all deployment paths and HTTP calls are isolated.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bell-test-"));
process.on("exit", () => {
  // Only remove the exact temporary directory created by this test process.
  if (path.dirname(fs.realpathSync(sandbox)) === fs.realpathSync(os.tmpdir()) && path.basename(sandbox).startsWith("agent-bell-test-")) fs.rmSync(sandbox, { recursive: true });
});

function fixture(name, interactiveAnswers) {
  const root = path.join(sandbox, name);
  const repo = path.join(root, "repo with spaces 中文 #");
  const home = path.join(root, "home");
  const codex = path.join(home, ".codex");
  const pi = path.join(home, ".pi", "agent");
  const antigravity = path.join(home, ".gemini", "config", "plugins", "agent-bell");
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(path.join(home, "tmp"), { recursive: true });
  for (const file of ["install.mjs", "send-agent-bell.mjs", "agent-bell.ts"]) fs.copyFileSync(path.join(HERE, file), path.join(repo, file));
  const log = path.join(root, "requests.jsonl");
  const preload = path.join(root, "preload.mjs");
  fs.writeFileSync(preload, `
import os from "node:os";
import fs from "node:fs";
import readline from "node:readline/promises";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
os.homedir = () => ${JSON.stringify(home)};
os.tmpdir = () => ${JSON.stringify(path.join(home, "tmp"))};
const openFile = fs.openSync;
fs.openSync = (file, ...args) => {
  if (file === process.env.BELL_TEST_TRANSCRIPT) fs.writeFileSync(file + ".opened", "");
  return openFile(file, ...args);
};
if (${Boolean(interactiveAnswers)}) {
  Object.defineProperty(process.stdin, "isTTY", { value: true });
  Object.defineProperty(process.stdout, "isTTY", { value: true });
  const answers = ${JSON.stringify(interactiveAnswers || [])};
  readline.createInterface = ({output}) => ({
    async question(prompt) {
      output.write(prompt);
      const answer = answers.shift();
      if (answer === undefined) throw new Error("unexpected question");
      output.write(answer + "\\n");
      return answer;
    }, close() {},
  });
}
const originalSpawn = childProcess.spawn;
childProcess.spawn = (bin, args, options) => {
  const index = args.findIndex(arg => arg === "--worker" || arg === "--summarize-only");
  if (index !== -1) {
    const file = args[index + 1];
    const dir = file.slice(0, Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\\\")));
    fs.appendFileSync(${JSON.stringify(path.join(root, "job-modes.jsonl"))}, JSON.stringify({fileMode: fs.statSync(file).mode & 0o777, dirMode: fs.statSync(dir).mode & 0o777}) + "\\n");
    if (process.env.BELL_TEST_SPAWN_FAIL) throw new Error("synthetic spawn failure");
  }
  return originalSpawn(bin, args, options);
};
syncBuiltinESMExports();
globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({url, body, proxy: Boolean(process.env.AGENT_BELL_SUMMARIZE_ONLY)}) + "\\n");
  if (process.env.BELL_TEST_FAIL) throw new Error("secret_do_not_print");
  if (url.endsWith("/chat/completions") && process.env.BELL_TEST_DIRECT_FAIL && !process.env.AGENT_BELL_SUMMARIZE_ONLY) throw new Error("synthetic direct failure");
  if (url.endsWith("/chat/completions")) return { ok: true, json: async () => ({ choices: [{ message: { content: "模拟任务摘要" } }] }) };
  if (url === "https://open.feishu.cn/open-apis/bot/v2/hook/offline-fixture") return { ok: true, json: async () => ({code: process.env.BELL_TEST_REJECT ? 19024 : 0}) };
  throw new Error("unexpected endpoint");
};
`);
  const env = { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` };
  for (const key of ["CODEX_HOME", "PI_CODING_AGENT_DIR", "ANTIGRAVITY_BELL_DIR", "CODEX_CLI_PATH", "FEISHU_WEBHOOK", "WXPUSHER_SYNC", "WXPUSHER_AGENT", "CODEX_STOP_WXPUSHER_DRY_RUN", "AGENT_BELL_SYNC", "AGENT_BELL_SUMMARIZE_ONLY", "AGENT_BELL_DRY_RUN", "AGENT_BELL_AGENT"]) delete env[key];
  function run(args = [], extraEnv = {}, input = "", script = path.join(repo, "install.mjs")) {
    return spawnSync(process.execPath, [script, ...args], { env: { ...env, ...extraEnv }, input, encoding: "utf8", timeout: 10_000, windowsHide: true });
  }
  function write(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  }
  function requests() { return fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []; }
  function jobModes() { const file = path.join(root, "job-modes.jsonl"); return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse) : []; }
  return { repo, home, codex, pi, antigravity, env, run, write, requests, jobModes };
}

const webhook = "https://open.feishu.cn/open-apis/bot/v2/hook/offline-fixture";
const credentials = { FEISHU_WEBHOOK: webhook };
function succeeds(result) { assert.equal(result.status, 0, result.stderr || result.error?.message); }

test("both targets install independently and repeat without rewriting hooks", () => {
  const f = fixture("both");
  const args = ["--agent", "both", "--host", "laptop", "--non-interactive"];
  succeeds(f.run(args, credentials));
  for (const dir of [f.codex, f.pi]) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "agent-bell.json"))).host, "laptop");
    assert.equal(fs.readFileSync(path.join(dir, "send-agent-bell.mjs"), "utf8"), fs.readFileSync(path.join(HERE, "send-agent-bell.mjs"), "utf8"));
  }
  assert.ok(fs.existsSync(path.join(f.pi, "extensions", "agent-bell.ts")));
  const hooksPath = path.join(f.codex, "hooks.json");
  const bytes = fs.readFileSync(hooksPath, "utf8");
  const mtime = fs.statSync(hooksPath).mtimeMs;
  const second = f.run(args, credentials);
  succeeds(second);
  assert.equal(fs.readFileSync(hooksPath, "utf8"), bytes);
  assert.equal(fs.statSync(hooksPath).mtimeMs, mtime);
  assert.equal(JSON.parse(bytes).hooks.Stop.length, 1);
  assert.match(second.stdout, /Stop hook 已注册/);
  assert.match(second.stdout, /保留 .+send-agent-bell\.mjs/);
  assert.equal(f.requests().length, 0);
});

test("Pi-only setup and explicit test do not require Codex or a model call", () => {
  const f = fixture("pi only");
  succeeds(f.run(["--agent", "pi", "--test", "--non-interactive"], credentials));
  assert.equal(fs.existsSync(f.codex), false);
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].body.content.text, /^通知测试\n.+ · Pi · \d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/);
});

test("Feishu installs interactively, delivers text and reports a rejected keyword", () => {
  const url = "https://open.feishu.cn/open-apis/bot/v2/hook/offline-fixture";
  const f = fixture("feishu", [url, "desktop", "n"]);
  const installed = f.run(["--agent", "both", "--channel", "feishu"]);
  succeeds(installed);
  assert.ok(!installed.stdout.includes(url));
  for (const [dir, agent] of [[f.codex, "Codex"], [f.pi, "Pi"]]) {
    const sender = path.join(dir, "send-agent-bell.mjs");
    const payload = JSON.stringify({last_assistant_message: "模拟任务摘要"});
    succeeds(f.run(["--agent", agent], {AGENT_BELL_SYNC: "1"}, payload, sender));
    const request = f.requests().at(-1);
    assert.equal(request.url, url);
    assert.equal(request.body.msg_type, "text");
    if (agent === "Codex") {
      assert.match(request.body.content.text, /^模拟任务摘要\ndesktop · \d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/);
    } else {
      assert.match(request.body.content.text, /^模拟任务摘要\ndesktop · Pi · \d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/);
    }
    const failure = f.run(["--test"], {BELL_TEST_REJECT: "1"}, "", sender);
    assert.equal(failure.status, 1);
    assert.ok(!failure.stderr.includes(url));
  }
  succeeds(f.run(["--agent", "both", "--non-interactive"]));
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.codex, "agent-bell.json"))).feishu_webhook, url);
  const bad = f.run(["--agent", "both", "--non-interactive"], {FEISHU_WEBHOOK: "invalid-secret"});
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stderr, /invalid-secret/);
  assert.equal(f.run(["--agent", "pi", "--channel", "wxpusher", "--non-interactive"]).status, 1);
});

test("the registered hook command executes through the platform shell with spaces and quotes", () => {
  const f = fixture("shell 'quoted' path");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  const command = JSON.parse(fs.readFileSync(path.join(f.codex, "hooks.json"))).hooks.Stop[0].hooks[0].command;
  const result = spawnSync(command, { shell: true, env: { ...f.env, AGENT_BELL_SYNC: "1" }, input: JSON.stringify({ last_assistant_message: "shell 通知" }), encoding: "utf8", timeout: 10_000, windowsHide: true });
  succeeds(result);
  assert.deepEqual(JSON.parse(result.stdout), {});
  assert.equal(f.requests().length, 1);
});

test("Pi setup with explicit credentials ignores unrelated broken Codex config", () => {
  const f = fixture("pi independence");
  f.write(path.join(f.codex, "agent-bell.json"), "broken codex config");
  succeeds(f.run(["--agent", "pi", "--non-interactive"], credentials));
  assert.equal(fs.readFileSync(path.join(f.codex, "agent-bell.json"), "utf8"), "broken codex config");
  assert.equal(fs.existsSync(path.join(f.codex, "hooks.json")), false);
});

test("dry run writes nothing, and dry run cannot send a test", () => {
  const f = fixture("dry");
  const preview = f.run(["--agent", "both", "--dry-run"], credentials);
  succeeds(preview);
  assert.match(preview.stdout, /新增 .+hooks\.json/);
  assert.doesNotMatch(preview.stdout, /offline-fixture/);
  assert.equal(fs.existsSync(f.codex), false);
  assert.equal(fs.existsSync(f.pi), false);
  assert.equal(f.run(["--agent", "both", "--dry-run", "--test"], credentials).status, 1);
  assert.equal(f.requests().length, 0);
});

test("invalid hooks abort before changing any deployment file and hide secrets", () => {
  for (const [index, value] of ['{"secret":"secret_do_not_print",', { hooks: [] }, { hooks: { Stop: null } }, { hooks: { Stop: [{ hooks: null }] } }].entries()) {
    const f = fixture(`bad hooks ${index}`);
    const file = path.join(f.codex, "hooks.json");
    f.write(file, value);
    const bytes = fs.readFileSync(file, "utf8");
    const result = f.run(["--agent", "both", "--non-interactive"], credentials);
    assert.equal(result.status, 1);
    assert.equal(fs.readFileSync(file, "utf8"), bytes);
    assert.equal(fs.existsSync(path.join(f.codex, "agent-bell.json")), false);
    assert.equal(fs.existsSync(f.pi), false);
    assert.doesNotMatch(result.stderr, /secret_do_not_print/);
  }
});

test("existing hooks and per-machine config survive a credential update", () => {
  const f = fixture("preserve");
  const oldHook = { description: "keep", hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hello" }] }], Stop: [{ matcher: "", hooks: [{ type: "command", command: "echo done" }] }] } };
  f.write(path.join(f.codex, "hooks.json"), oldHook);
  f.write(path.join(f.codex, "agent-bell.json"), { feishu_webhook: webhook + "-old", host: "old-host", proxy: "http://127.0.0.1:7897", summary: { model: "fixture-model", api_key: "fixture-key", base_url: "https://summary.invalid/v1" } });
  f.write(path.join(f.repo, "agent-bell.json"), { feishu_webhook: webhook });
  succeeds(f.run(["--agent", "codex", "--non-interactive"]));
  const config = JSON.parse(fs.readFileSync(path.join(f.codex, "agent-bell.json")));
  assert.equal(config.feishu_webhook, webhook);
  assert.equal(config.host, "old-host");
  assert.equal(config.proxy, "http://127.0.0.1:7897");
  assert.equal(config.summary.model, "fixture-model");
  const hooks = JSON.parse(fs.readFileSync(path.join(f.codex, "hooks.json")));
  assert.deepEqual(hooks.hooks.SessionStart, oldHook.hooks.SessionStart);
  assert.deepEqual(hooks.hooks.Stop[0], oldHook.hooks.Stop[0]);
  assert.equal(hooks.hooks.Stop.length, 2);
});

test("legacy Pi credentials migrate without changing the old Codex files", () => {
  const f = fixture("legacy pi");
  const file = path.join(f.codex, "agent-bell.json");
  f.write(file, { feishu_webhook: webhook, host: "legacy-host", summary: { model: "keep" } });
  const bytes = fs.readFileSync(file, "utf8");
  succeeds(f.run(["--agent", "pi", "--non-interactive"]));
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.pi, "agent-bell.json"))).summary.model, "keep");
  assert.equal(fs.existsSync(path.join(f.codex, "hooks.json")), false);
});

test("legacy Codex command retains exact hook bytes; --node changes only our handler", () => {
  const f = fixture("legacy hook");
  const file = path.join(f.codex, "hooks.json");
  const command = `node "${path.join(f.codex, "send-agent-bell.mjs")}"`;
  const hook = { type: "command", command, timeout: 5 };
  f.write(file, { hooks: { Stop: [{ hooks: [hook] }] } });
  const bytes = fs.readFileSync(file, "utf8");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  succeeds(f.run(["--agent", "codex", "--node", process.execPath, "--non-interactive"], credentials));
  const groups = JSON.parse(fs.readFileSync(file)).hooks.Stop;
  assert.equal(groups.length, 1);
  assert.equal(groups[0].hooks[0].timeout, 5);
  assert.notEqual(groups[0].hooks[0].command, command);
});

test("Codex migration removes obsolete credentials and keeps the trusted Stop command working", () => {
  const f = fixture("upgrade");
  const legacy = path.join(f.codex, "send-wxpusher-stop.mjs");
  const oldConfig = path.join(f.codex, "wxpusher.json");
  const oldHook = {hooks: {Stop: [{hooks: [{type: "command", command: `node "${legacy}"`}]}]}};
  f.write(legacy, "// old sender");
  f.write(oldConfig, {feishu_webhook: webhook, host: "desktop", channel: "feishu", spt: "obsolete", uids: ["obsolete"]});
  f.write(path.join(f.codex, "hooks.json"), oldHook);
  const args = ["--agent", "codex", "--non-interactive"];
  succeeds(f.run([...args, "--dry-run"]));
  assert.ok(fs.existsSync(oldConfig));
  succeeds(f.run(args));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.codex, "hooks.json"))), oldHook);
  const config = JSON.parse(fs.readFileSync(path.join(f.codex, "agent-bell.json")));
  assert.equal(config.feishu_webhook, webhook);
  assert.ok(!JSON.stringify(config).includes("obsolete"));
  assert.ok(!fs.existsSync(oldConfig));
  succeeds(f.run(args));
  succeeds(f.run([], {AGENT_BELL_SYNC: "1"}, JSON.stringify({title: "迁移测试"}), legacy));
  assert.equal(f.requests().length, 1);
  assert.equal(f.requests()[0].url, webhook);
});

test("a non-executable Node path fails before deployment", { skip: process.platform === "win32" }, () => {
  const f = fixture("non-executable Node");
  const nodePath = path.join(f.repo, "not-executable");
  f.write(nodePath, "fixture");
  fs.chmodSync(nodePath, 0o600);
  const result = f.run(["--agent", "both", "--node", nodePath, "--non-interactive"], credentials);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /执行权限/);
  assert.equal(fs.existsSync(f.codex), false);
  assert.equal(fs.existsSync(f.pi), false);
});

test("bad configs and unknown options fail without deployment or credential disclosure", () => {
  const f = fixture("bad config");
  const file = path.join(f.repo, "agent-bell.json");
  f.write(file, '{"spt":"secret_do_not_print",');
  const result = f.run(["--agent", "both", "--non-interactive"]);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /secret_do_not_print/);
  assert.equal(fs.existsSync(f.codex), false);
  assert.equal(f.run(["--unknown"]).status, 1);
  assert.equal(f.run(["--agent"]).status, 1);
  const clean = fixture("missing webhook");
  assert.equal(clean.run(["--agent", "pi", "--non-interactive"]).status, 1);
  succeeds(clean.run(["--help"]));
  assert.equal(fs.existsSync(clean.pi), false);
});

test("interactive setup hides the webhook and needs no repository JSON", () => {
  const f = fixture("interactive", [webhook, "desktop", "n"]);
  fs.mkdirSync(f.pi, { recursive: true });
  const result = f.run();
  succeeds(result);
  assert.deepEqual(fs.readdirSync(f.pi), []);
  assert.doesNotMatch(result.stdout, /\bpi\b|\bboth\b/i);
  assert.ok(!(result.stdout + result.stderr).includes(webhook));
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.codex, "agent-bell.json"))).feishu_webhook, webhook);
  assert.equal(f.requests().length, 0);
});

test("interactive test consent sends the selected agent notification", () => {
  const f = fixture("interactive test", [webhook, "desktop", "y"]);
  succeeds(f.run(["--agent", "pi"]));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].body.content.text, /Pi/);
});

test("installer reports test failure and keeps the installed configuration", () => {
  const f = fixture("install test failure");
  const result = f.run(["--agent", "pi", "--test", "--non-interactive"], { ...credentials, BELL_TEST_FAIL: "1" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /测试推送失败/);
  assert.doesNotMatch(result.stderr, /secret_do_not_print/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.pi, "agent-bell.json"))).feishu_webhook, webhook);
});

test("sender test failure is observable but ordinary hook errors never block", () => {
  const f = fixture("sender errors");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  const sender = path.join(f.codex, "send-agent-bell.mjs");
  const failure = f.run(["--test"], { BELL_TEST_FAIL: "1" }, "", sender);
  assert.equal(failure.status, 1);
  assert.doesNotMatch(failure.stderr, /secret_do_not_print/);
  const malformed = f.run([], {}, "not-json", sender);
  succeeds(malformed);
  assert.deepEqual(JSON.parse(malformed.stdout), {});
  const dry = f.run([], { AGENT_BELL_DRY_RUN: "1" }, "{}", sender);
  succeeds(dry);
  assert.deepEqual(JSON.parse(dry.stdout), {});
});

test("sender falls back without model credentials, and supports Codex env_key summaries", () => {
  const f = fixture("summary");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  const sender = path.join(f.codex, "send-agent-bell.mjs");
  succeeds(f.run([], { AGENT_BELL_SYNC: "1" }, JSON.stringify({ last_assistant_message: "**完成修复**\n详情" }), sender));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].body.content.text, /^完成修复\n.+ · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  f.write(path.join(f.codex, "config.toml"), 'model = "fixture-model"\nmodel_provider = "fixture"\n[model_providers.fixture]\nbase_url = "https://summary.invalid/v1"\nenv_key = "BELL_TEST_PROVIDER_KEY"\n');
  succeeds(f.run([], { AGENT_BELL_SYNC: "1", BELL_TEST_PROVIDER_KEY: "fixture-key" }, JSON.stringify({ last_assistant_message: "完成修复" }), sender));
  assert.equal(f.requests().length, 3);
  assert.equal(f.requests()[1].body.model, "fixture-model");
  assert.match(f.requests()[2].body.content.text, /模拟任务摘要/);
});

test("Codex reads the transcript only for a configured summary and tolerates malformed records", () => {
  const f = fixture("transcript reads");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  const sender = path.join(f.codex, "send-agent-bell.mjs");
  const file = path.join(f.home, "transcript.jsonl");
  f.write(file, [
    JSON.stringify({ type: "message", role: "user", content: [{ type: "input_text", text: "测试请求" }] }),
    "null",
    "incomplete",
  ].join("\n"));
  const env = { AGENT_BELL_SYNC: "1", BELL_TEST_TRANSCRIPT: file };
  const input = { transcript_path: file, last_assistant_message: "测试回答" };
  succeeds(f.run([], env, JSON.stringify(input), sender));
  assert.equal(fs.existsSync(file + ".opened"), false);
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].body.content.text, /^测试回答\n/);
  const model = { model: "demo", base_url: "https://summary.invalid/v1", api_key: "fixture" };
  succeeds(f.run([], env, JSON.stringify({ ...input, ...model }), sender));
  assert.equal(fs.existsSync(file + ".opened"), true);
  assert.equal(f.requests().length, 3);
  assert.match(f.requests()[1].body.messages[1].content, /测试请求/);
  fs.appendFileSync(file, "\n" + JSON.stringify({
    type: "message", role: "user", content: [{ type: "input_image" }],
  }));
  succeeds(f.run([], env, JSON.stringify({ ...input, ...model }), sender));
  assert.doesNotMatch(f.requests()[3].body.messages[1].content, /测试请求/);
});

test("Codex suggestion results and empty completions never request summaries or push", () => {
  const f = fixture("ignored completions");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  f.write(path.join(f.codex, "config.toml"), 'model = "fixture-model"\nmodel_provider = "fixture"\n[model_providers.fixture]\nbase_url = "https://summary.invalid/v1"\nenv_key = "BELL_TEST_PROVIDER_KEY"\n');
  const sender = path.join(f.codex, "send-agent-bell.mjs");
  for (const payload of [
    {}, null, { last_assistant_message: null }, { last_assistant_message: " \n " },
    { last_assistant_message: "<think>只有思考内容</think>" },
    { last_user_message: "尚未完成的请求", last_assistant_message: "" },
    { last_assistant_message: '{"suggestions":[]}' },
    { last_user_message: "后台建议请求", last_assistant_message: ' { "suggestions": [] } ' },
    { last_assistant_message: '{"suggestions":[{"title":"后台建议"}]}' },
  ]) {
    const result = f.run([], { AGENT_BELL_SYNC: "1", BELL_TEST_PROVIDER_KEY: "fixture-key" }, JSON.stringify(payload), sender);
    succeeds(result);
    assert.deepEqual(JSON.parse(result.stdout), {});
    assert.equal(f.requests().length, 0, JSON.stringify(payload));
  }
  succeeds(f.run([], {}, '{"last_assistant_message":"{\\"suggestions\\":[]}"}', sender));
  assert.equal(fs.readdirSync(path.join(f.home, "tmp")).length, 0);
});

test("worker skips suggestion results and missing payloads", () => {
  const f = fixture("ignored worker");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  const sender = path.join(f.codex, "send-agent-bell.mjs");
  const job = path.join(f.home, "tmp", "job.json");
  f.write(job, { last_assistant_message: '{"suggestions":[]}' });
  succeeds(f.run(["--worker", job], {}, "", sender));
  assert.equal(fs.existsSync(job), false);
  succeeds(f.run(["--worker", job], {}, "", sender));
  assert.equal(f.requests().length, 0);
});

test("normal text, business JSON, explicit titles and Pi replies still push", () => {
  const f = fixture("preserved completions");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  const sender = path.join(f.codex, "send-agent-bell.mjs");
  for (const [payload, agent, expected] of [
    [{ last_assistant_message: "修复已完成" }, "Codex", "修复已完成"],
    [{ last_assistant_message: '{"status":"ok"}' }, "Codex", '{"status":"ok"}'],
    [{ last_assistant_message: '{"suggestions":[],"status":"ok"}' }, "Codex", '"status":"ok"'],
    [{ last_assistant_message: '说明：{"suggestions":[]}' }, "Codex", "说明："],
    [{ title: "手动通知" }, "Codex", "手动通知"],
    [{ last_assistant_message: '{"suggestions":[]}' }, "Pi", '{"suggestions":[]}'],
  ]) {
    succeeds(f.run(["--agent", agent], { AGENT_BELL_SYNC: "1" }, JSON.stringify(payload), sender));
    assert.ok(f.requests().at(-1).body.content.text.includes(expected));
  }
  assert.equal(f.requests().length, 6);
});

test("detached worker consumes its payload and sends without blocking the hook", async () => {
  const f = fixture("worker");
  succeeds(f.run(["--agent", "pi", "--non-interactive"], credentials));
  const result = f.run(["--agent", "Pi"], {}, JSON.stringify({ last_assistant_message: "后台通知" }), path.join(f.pi, "send-agent-bell.mjs"));
  succeeds(result);
  assert.deepEqual(JSON.parse(result.stdout), {});
  for (let i = 0; i < 50 && f.requests().length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].body.content.text, /^后台通知\n.+ · Pi · \d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/);
  assert.equal(fs.readdirSync(path.join(f.home, "tmp")).length, 0);
});

test("Pi extension sends to its own directory and clears stale round messages", { skip: Number(process.versions.node.split(".")[0]) < 24 }, () => {
  const f = fixture("extension");
  const code = `
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
const sent = [];
childProcess.spawn = (bin, args, options) => {
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = (data) => sent.push({bin, args, payload: JSON.parse(data), options});
  child.unref = () => {};
  return child;
};
syncBuiltinESMExports();
const extension = (await import(${JSON.stringify(pathToFileURL(path.join(f.repo, "agent-bell.ts")).href)})).default;
const handlers = {};
extension({ on(event, handler) { handlers[event] = handler; } });
handlers.agent_start();
handlers.message_end({message: {role: "user", content: [{type: "text", text: "构建通知"}]}});
handlers.message_end({message: {role: "assistant", content: [{type: "text", text: "完成"}]}});
await handlers.agent_settled({}, {});
assert.equal(sent[0].args[0], ${JSON.stringify(path.join(f.pi, "send-agent-bell.mjs"))});
assert.equal(sent[0].payload.last_user_message, "构建通知");
assert.equal(sent[0].payload.last_assistant_message, "完成");
assert.equal(sent[0].options.windowsHide, true);
handlers.agent_start();
await handlers.agent_settled({}, {});
assert.equal(sent.length, 1);
handlers.message_end({message: {role: "assistant", content: "上一轮回答"}});
handlers.message_end({message: {role: "user", content: "新请求"}});
await handlers.agent_settled({}, {});
assert.equal(sent.length, 1);
handlers.message_end({message: {role: "assistant", content: "新回答"}});
await handlers.agent_settled({}, {});
assert.equal(sent[1].payload.last_user_message, "新请求");
assert.equal(sent[1].payload.last_assistant_message, "新回答");
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: f.env, encoding: "utf8", timeout: 10_000, windowsHide: true });
  succeeds(result);
});


test("proxy is a fallback, private jobs are cleaned after success and spawn failures", () => {
  for (const [name, extra, expectedSummaries] of [
    ["direct success", {}, 1],
    ["proxy fallback", { BELL_TEST_DIRECT_FAIL: "1" }, 2],
    ["proxy spawn failure", { BELL_TEST_DIRECT_FAIL: "1", BELL_TEST_SPAWN_FAIL: "1" }, 1],
  ]) {
    const f = fixture(name);
    f.write(path.join(f.repo, "agent-bell.json"), {
      feishu_webhook: webhook, proxy: "http://proxy.invalid", node: process.execPath,
      summary: { model: "fixture", base_url: "https://summary.invalid/v1", api_key: "fixture-key" },
    });
    succeeds(f.run(["--agent", "codex", "--non-interactive"]));
    succeeds(f.run([], { AGENT_BELL_SYNC: "1", ...extra }, JSON.stringify({ last_assistant_message: "完成离线验证" }), path.join(f.codex, "send-agent-bell.mjs")));
    const summaries = f.requests().filter(r => r.url.endsWith("/chat/completions"));
    assert.equal(summaries.length, expectedSummaries);
    assert.equal(summaries[0].proxy, false);
    if (summaries.length === 2) assert.equal(summaries[1].proxy, true);
    assert.equal(f.requests().filter(r => r.url === webhook).length, 1);
    if (name === "direct success") assert.equal(f.jobModes().length, 0);
    else {
      assert.equal(f.jobModes().length, 1);
      if (process.platform !== "win32") assert.deepEqual(f.jobModes()[0], {fileMode: 0o600, dirMode: 0o700});
    }
    assert.deepEqual(fs.readdirSync(path.join(f.home, "tmp")), []);
  }
});

test("detached worker spawn failure cleans its private payload without failing the hook", () => {
  const f = fixture("failed worker spawn");
  succeeds(f.run(["--agent", "codex", "--non-interactive"], credentials));
  const result = f.run([], { BELL_TEST_SPAWN_FAIL: "1" }, JSON.stringify({ last_assistant_message: "离线任务" }), path.join(f.codex, "send-agent-bell.mjs"));
  succeeds(result);
  assert.deepEqual(JSON.parse(result.stdout), {});
  if (process.platform !== "win32") assert.deepEqual(f.jobModes(), [{fileMode: 0o600, dirMode: 0o700}]);
  assert.deepEqual(fs.readdirSync(path.join(f.home, "tmp")), []);
  assert.equal(f.requests().length, 0);
});

test("Antigravity installs as a plugin, executes its Stop hook via platform shell, and filters non-idle turns", () => {
  const f = fixture("antigravity 'quoted' path");
  succeeds(f.run(["--agent", "all", "--host", "laptop", "--non-interactive"], credentials));
  assert.ok(fs.existsSync(path.join(f.antigravity, "plugin.json")));
  const command = JSON.parse(fs.readFileSync(path.join(f.antigravity, "hooks.json"), "utf8"))["agent-bell"].Stop[0].command;
  const transcript = path.join(f.home, "transcript.jsonl");
  f.write(transcript, [
    JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>\n整理通知格式\n</USER_REQUEST>\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>" }),
    JSON.stringify({ type: "PLANNER_RESPONSE", content: "**已统一通知为两行格式**\n补充说明" }),
  ].join("\n") + "\n");
  for (const skipped of [
    { terminationReason: "USER_CANCELED", fullyIdle: true, transcriptPath: transcript },
    { terminationReason: "NO_TOOL_CALL", continuationActive: true, fullyIdle: true, transcriptPath: transcript },
    { terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: false, transcriptPath: transcript },
  ]) {
    const res = spawnSync(command, { cwd: f.antigravity, shell: true, env: { ...f.env, AGENT_BELL_SYNC: "1" }, input: JSON.stringify(skipped), encoding: "utf8", timeout: 10_000, windowsHide: true });
    succeeds(res);
    assert.deepEqual(JSON.parse(res.stdout), {});
    assert.equal(f.requests().length, 0);
  }
  const donePayload = JSON.stringify({ terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true, transcriptPath: transcript });
  const ok = spawnSync(command, { cwd: f.antigravity, shell: true, env: { ...f.env, AGENT_BELL_SYNC: "1" }, input: donePayload, encoding: "utf8", timeout: 10_000, windowsHide: true });
  succeeds(ok);
  assert.deepEqual(JSON.parse(ok.stdout), {});
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].body.content.text, /^已统一通知为两行格式\nlaptop · Antigravity · \d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/);
  if (process.platform === "win32") {
    const cmdVerbatim = spawnSync("cmd.exe", ["/c", command], { cwd: f.antigravity, windowsVerbatimArguments: true, env: { ...f.env, AGENT_BELL_SYNC: "1" }, input: donePayload, encoding: "utf8", timeout: 10_000, windowsHide: true });
    succeeds(cmdVerbatim);
    assert.equal(f.requests().length, 2);
  }
});

test("Antigravity never pairs a new request with the previous turn's answer", () => {
  const f = fixture("turn boundaries");
  succeeds(f.run(["--agent", "antigravity", "--non-interactive"], credentials));
  const sender = path.join(f.antigravity, "send-agent-bell.mjs");
  const transcriptPath = path.join(f.home, "turns.jsonl");
  const payload = {
    terminationReason: "NO_TOOL_CALL", fullyIdle: true, transcriptPath,
    model: "fixture", base_url: "https://summary.invalid/v1", api_key: "fixture",
  };
  const stop = () => f.run(["--agent", "Antigravity"], { AGENT_BELL_SYNC: "1" }, JSON.stringify(payload), sender);
  const turns = [
    { type: "USER_INPUT", content: "旧请求" },
    { type: "PLANNER_RESPONSE", content: "旧回答" },
    { type: "USER_INPUT", content: "<USER_REQUEST>新请求</USER_REQUEST>" },
  ];
  f.write(transcriptPath, turns.map(JSON.stringify).join("\n"));
  succeeds(stop());
  assert.equal(f.requests().length, 0);
  turns.push({ type: "PLANNER_RESPONSE", content: "新回答" });
  f.write(transcriptPath, turns.map(JSON.stringify).join("\n"));
  succeeds(stop());
  assert.equal(f.requests().length, 2);
  assert.equal(f.requests()[0].body.messages[1].content, "用户：新请求\n助手：新回答");
  turns.push({ type: "USER_INPUT", content: "<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>" },
             { type: "PLANNER_RESPONSE", content: "仅有回答" });
  f.write(transcriptPath, turns.map(JSON.stringify).join("\n"));
  succeeds(stop());
  assert.equal(f.requests().length, 4);
  assert.doesNotMatch(f.requests()[2].body.messages[1].content, /请求/);
});

test("Codex CLI fallback summarizes when auth.json is present without an HTTP provider", () => {
  const f = fixture("codex cli summary");
  succeeds(f.run(["--agent", "antigravity", "--host", "laptop", "--non-interactive"], credentials));
  f.write(path.join(f.codex, "auth.json"), { auth_mode: "chatgpt" });
  const mockCodex = path.join(f.home, "mock-codex.mjs");
  f.write(mockCodex, `
import fs from "node:fs";
const args = process.argv.slice(2);
const outIdx = args.indexOf("-o");
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { stdin += c; });
process.stdin.on("end", () => {
  if (process.env.AGENT_BELL_DRY_RUN === "1" && args.includes("exec") && args.includes("--ephemeral") && outIdx !== -1 && stdin.includes("原始回复详情")) {
    fs.writeFileSync(args[outIdx + 1], "**复用 Codex 模型生成摘要**\\n多余行");
  }
});
`);
  const sender = path.join(f.antigravity, "send-agent-bell.mjs");
  const res = f.run(["--agent", "Antigravity"], { AGENT_BELL_SYNC: "1", CODEX_CLI_PATH: mockCodex }, JSON.stringify({ last_user_message: "测试摘要", last_assistant_message: "原始回复详情" }), sender);
  succeeds(res);
  assert.equal(f.requests().length, 1);
  assert.match(f.requests()[0].body.content.text, /^复用 Codex 模型生成摘要\nlaptop · Antigravity · \d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/);
  assert.deepEqual(fs.readdirSync(path.join(f.home, "tmp")), []);
});
