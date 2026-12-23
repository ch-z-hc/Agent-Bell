# Agent-Bell

Codex / Antigravity 每轮回复结束后，飞书群机器人会发送一条任务摘要，附上机器名和北京时间。

## 通知示例

```text
修复了登录页的表单验证
laptop · 2026-12-04 15:30
```

非 Codex 客户端会在第二行附带客户端名称，如 `laptop · Antigravity · 2026-12-04 15:30`。

## 使用

[安装指南](docs/guide.md) · [配置说明](docs/configuration.md)

没有可用的摘要模型时，通知使用最后回复的首行。

通知正文发送至配置的飞书群。生成模型摘要时，本轮请求和最后回复会发送至所选模型服务。

[MIT License](LICENSE)
