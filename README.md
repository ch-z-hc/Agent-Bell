# Agent-Bell

Codex / Pi 回合结束通知工具，通过飞书群机器人把任务摘要发到手机和桌面端。

## Codex 通知示例

```text
修复了登录页的表单验证
laptop · 2026-12-04 15:30
```

## 使用

[安装指南](docs/guide.md) · [配置说明](docs/configuration.md)

Codex 和 Pi 可分别安装或同时使用。未配置摘要模型时，通知使用最后回复的首行。

通知正文发送至配置的飞书群。启用模型摘要时，本轮请求和最后回复会发送至所选模型服务。

[MIT License](LICENSE)
