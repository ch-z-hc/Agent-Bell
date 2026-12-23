# 使用指南

[返回 README](../README.md)

## 安装

需要 Node.js 18+，以及支持 `Stop` hook 的 Codex 或 Antigravity。

下载项目：

```sh
git clone https://github.com/ch-z-hc/Agent-Bell.git
cd Agent-Bell
```

**飞书**：在桌面端打开用于接收摘要的群，选择「设置 → 群机器人 → 添加机器人 → 自定义机器人」。复制 Webhook 地址，如启用关键词校验，请把各发送端的机器名分别添加为关键词。运行：

```sh
node install.mjs
```

按提示粘贴飞书 Webhook 并填写机器名。凭据输入时不回显，回车可沿用已有值。安装结束时可选择发送测试通知，默认不发送。

安装后，在 Codex 中打开 `/hooks`，审阅、信任并启用通知 hook。见 [Codex 的 hook 信任检查](https://learn.chatgpt.com/docs/hooks)。

如已安装 Codex，可再追加安装到 Antigravity（首次安装会复制 `~/.codex/agent-bell.json` 中的飞书配置到独立副本）：

```sh
node install.mjs --agent antigravity --non-interactive
```

单独首次安装到 Antigravity 时请去掉 `--non-interactive`，按提示输入飞书 Webhook 与机器名。

## 验证通知

跳过交互，重新部署并发送一条 Codex 测试通知：

```sh
node install.mjs --non-interactive --test
```

测试不调用摘要模型。命令成功后，检查接收端是否收到消息，再让 Codex 跑完一轮，确认结束通知能自动触发。

## 配置

Codex 的配置和发送脚本保存在 `~/.codex/`，Antigravity 保存在 `~/.gemini/config/plugins/agent-bell/`，各自独立维护 `agent-bell.json` 与 `send-agent-bell.mjs`。

机器名和摘要代理可以通过参数设置（默认更新 Codex；如需同步修改 Antigravity，另加 `--agent antigravity`）：

```sh
node install.mjs --host desktop --proxy http://127.0.0.1:7897
```

`proxy` 只用于摘要请求。使用代理时，Node 需要支持 `NODE_USE_ENV_PROXY`；建议使用较新的 Node 24 版本。

配置文件、非交互安装、自定义目录和摘要端点，见 [配置说明](configuration.md)。完整参数可通过 `node install.mjs --help` 查看。

## 更新

在原仓库目录中运行：

```sh
git pull --ff-only
node install.mjs
```

安装器默认更新 Codex 部署副本，保留机器名等已有设置；如已安装 Antigravity，另运行 `node install.mjs --agent antigravity --non-interactive` 更新其插件副本。通知命令没变时，不重写 `hooks.json`；已有 JSON 损坏时会报错，而不是覆盖它。

## 常见问题

### 测试通知也收不到

飞书请检查 Webhook 是否属于目标群、关键词列表是否包含当前发送端的机器名，以及群通知是否开启。

### 测试正常，回合结束却没有通知

在 Codex 中打开 `/hooks`，确认通知 hook 已受信任且已启用。

### 摘要只是最后回复的第一行

没有取得可用的摘要模型时会这样。脚本会依次尝试 OpenAI 兼容的 `/chat/completions` 接口、配置中的 `summary` 端点，以及本机已登录的 `codex exec`；若均不可用则回退为首行，不影响通知发送。配置方式见 [摘要说明](configuration.md#摘要)。

## 数据与凭据

消息正文会发送到配置的飞书群。生成摘要时，本轮用户请求和最后一条回复还会发送给所选模型端点；涉及敏感内容的会话，安装前应考虑这两处数据传输。

Webhook 地址是推送凭据，不要提交到仓库、贴进日志或截图。仓库根目录的 `agent-bell.json` 已被 Git 忽略；使用自定义配置文件时，需自行避免将它提交。

## 开发

修改仓库中的源文件，再运行安装器部署；不要直接修改已部署目录中的副本。

```sh
node --check install.mjs
node --check send-agent-bell.mjs
node --test test.mjs
```

完整测试使用 Node 24+。测试在临时目录中安装，用模拟 HTTP 请求验证通知，不发送真实消息，也不改现有部署。

提交问题或改动时，请附上 Codex 与 Node 版本、复现命令和测试结果，不要附真实 Webhook 或 API key。
