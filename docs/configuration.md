# 配置说明

## 非交互安装

把飞书群自定义机器人的 Webhook 地址写入本地 `agent-bell.json`：

```json
{
  "feishu_webhook": "https://open.feishu.cn/open-apis/bot/v2/hook/YOUR_WEBHOOK_ID"
}
```

把占位值换成群机器人的地址，然后运行：

```sh
node install.mjs --config agent-bell.json --non-interactive --dry-run
node install.mjs --config agent-bell.json --non-interactive
```

第一条只预览，第二条执行安装。非交互模式下不询问测试推送；需要测试时另加 `--test`。

也可以由运行环境提供 `FEISHU_WEBHOOK`，无需创建凭据文件或把 Webhook 写进命令行参数：

```sh
node install.mjs --non-interactive
```

这条命令要求环境中已有 `FEISHU_WEBHOOK`，或者已有可用的本地配置。

Webhook 的取值顺序是：本次交互输入 → `FEISHU_WEBHOOK` → `--config` 指定的文件（未指定时读取仓库的 `agent-bell.json`）→ 已安装的配置。

`host`、`proxy` 和 `node` 则优先采用命令行参数，其次是已安装的值，最后才是配置文件中的值。更新时不会用仓库里的机器设置覆盖另一台机器的设置。`summary` 等其他字段会合并，输入配置中的同名字段覆盖已有值。

## 安装参数

| 参数 | 作用 |
| --- | --- |
| `--agent <目标>` | 部署目标：`codex`（默认）、`antigravity`、`pi`、`both`（Codex + Pi）或 `all` |
| `--host <名称>` | 通知中显示的机器名，默认使用已有值或系统主机名 |
| `--config <文件>` | 读取本地 JSON 配置文件 |
| `--proxy <URL>` | 摘要请求使用的代理，不为通知推送请求设置代理 |
| `--node <路径>` | Node 可执行文件的绝对路径，默认沿用已有值或当前解释器 |
| `--non-interactive` | 不询问输入，缺少有效的飞书 Webhook 时退出 |
| `--dry-run` | 只显示将修改的文件，不写文件、不发消息 |
| `--test` | 安装后发送一条真实测试通知 |
| `--help` | 显示用法 |

`--dry-run` 和 `--test` 不能同时使用。

启用飞书关键词校验时，把各发送端的机器名分别添加为关键词。

## 部署位置

| 文件 | 默认位置 |
| --- | --- |
| Codex 运行时配置与脚本 | `~/.codex/agent-bell.json`、`~/.codex/send-agent-bell.mjs` |
| Codex 接入入口 | `~/.codex/hooks.json` 中的 `Stop` |
| Antigravity 插件目录 | `~/.gemini/config/plugins/agent-bell/`（含 `plugin.json`、`hooks.json`、`agent-bell.json`、`send-agent-bell.mjs`） |
| Pi 运行时配置、脚本与扩展 | `~/.pi/agent/agent-bell.json`、`~/.pi/agent/send-agent-bell.mjs`、`~/.pi/agent/extensions/agent-bell.ts` |

使用自定义目录时，可通过 `CODEX_HOME` 或 `PI_CODING_AGENT_DIR` 指定绝对路径（安装与运行时需保持一致）；Antigravity 安装目标目录可通过 `ANTIGRAVITY_BELL_DIR` 覆盖。

升级时，安装器会迁移已有的飞书地址和机器设置，并从安装目录移除旧配置。已注册旧版 Codex 命令的设备会保留一个同名转发脚本，使现有 hook 继续有效。

新注册的 hook 使用配置中的 Node 路径。显式传入 `--node` 会更新已有命令，之后可能需要在 Codex 中重新审阅 hook。

## 摘要

没有可用的模型端点时，通知使用最后回复的首行。生成模型摘要不是发送通知的前提。

没有有效回复或显式标题时，不发送完成通知。Codex 只含 `suggestions` 数组的 JSON 结果属于后台建议，也不推送；Antigravity 未正常结束、处于继续执行中（`continuationActive: true`）或后台任务尚未完全空闲（`fullyIdle: false`）的中间轮次同样不推送；普通 JSON 回复不受影响。

脚本按以下顺序生成一句话摘要：

1. 调用方传入的 OpenAI 兼容端点（如 Pi 当前会话模型），或从 Codex `config.toml` 解析到的 OpenAI 兼容 `/chat/completions` provider 配置（包括 `env_key` 指定的环境变量）。
2. 运行时配置中的 `summary`（OpenAI 兼容 `/chat/completions`）。
3. 本机已配置的 `codex exec`（当 `~/.codex` 下存在 `auth.json` 或非 `/chat/completions` 的 `config.toml` 时，以只读、无会话落盘、低推理档位调用 Codex CLI 自身模型，可直接复用 ChatGPT 登录态）。

如需指定备用端点，在对应客户端的运行时 `agent-bell.json`（如 `~/.codex/agent-bell.json` 或 `~/.gemini/config/plugins/agent-bell/agent-bell.json`）中添加：

```json
{
  "feishu_webhook": "https://open.feishu.cn/open-apis/bot/v2/hook/YOUR_WEBHOOK_ID",
  "host": "desktop",
  "summary": {
    "base_url": "https://your-api.example/v1",
    "api_key": "your-api-key",
    "model": "your-model"
  }
}
```

这是备用端点，优先级低于自动取得的端点；不修改 Codex 本身使用的模型。不要把含真实 key 的配置提交到仓库。

配置 `proxy` 后，每个摘要端点先尝试直连；仅在失败或没有有效摘要时，再尝试代理。直连成功不会额外调用一次模型。代理请求需要支持 `NODE_USE_ENV_PROXY` 的 Node。通知在后台处理。HTTP 摘要每次请求最多等待 25 秒；`codex exec` 每次最多等待 150 秒，包含 CLI 启动和模型生成时间。

## 调试

`AGENT_BELL_SYNC=1` 让发送脚本在前台完成摘要和推送，失败时返回非零退出码。`AGENT_BELL_DRY_RUN=1` 跳过摘要与推送；它不会撤销安装操作。

例如，在 Linux / macOS 上直接检查已部署的 Codex 发送脚本：

```sh
printf '%s' '{"last_assistant_message":"通知链路测试"}' \
  | AGENT_BELL_SYNC=1 node ~/.codex/send-agent-bell.mjs
```

这会发送真实消息，不是离线测试。Windows PowerShell 可设置 `$env:AGENT_BELL_SYNC = '1'`，将同样的 JSON 字符串通过管道传给发送脚本。优先用[使用指南](guide.md#验证通知)中的 `--test` 命令检查，不需要手动拼接 hook 输入。

发送脚本的 `--summarize-only <文件>` 只请求摘要模型，不向飞书发消息。文件格式为 `{ "target": { "base_url": "...", "api_key": "...", "model": "..." }, "context": "..." }`；结果以 `AGENT_BELL_RECAP:` 开头。此文件同样包含凭据，应妥善保管。

后台任务和代理助手使用独立临时目录（POSIX 权限 `0700`），其中的 payload 文件权限为 `0600`。消费完成或子进程启动失败后清理文件和空目录；临时内容可能包含凭据与对话片段。
