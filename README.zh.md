# @local/dsh-model-usage

[![dsh](https://img.shields.io/badge/dsh-plugin-dsh-3d5fe0)](https://github.com/topics/dsh-plugin)

[English](README.md) | 中文

监控 DSH 流经的每一次模型调用——**包括自定义模型接入**——查看调用情况与资源用量：提供方、模型、token 用量（输入 / 输出 / 缓存读 / 推理）、时延（首 token、总时长）、完成原因与失败码。

## 你得到什么

- **右侧栏「模型用量」标签页**：总览、按路由分组、最近调用记录，每 5 秒自动刷新。
- **`model_usage` 工具**（供代理调用）：`summary` 按提供方/模型分组的汇总、`recent` 最近调用记录、`providers` 当前已注册的模型路由。

仅记录调用元数据与 token 计数，任何请求内容都不会离开进程。

## 安装

```sh
dsh plugin --profile <profile> add https://github.com/<owner>/dsh-model-usage
```

开发期也可从本地目录安装：

```sh
dsh plugin --profile <profile> add /path/to/dsh-model-usage
```

然后在 **插件** 页启用该插件行。

## 配置

插件行的 `config` 支持：

| 字段 | 默认 | 含义 |
|---|---|---|
| `providers` | `[]`（全部） | 限定跟踪的提供方路由名；空列表跟踪所有提供方 |
| `logPath` | 不设置 | 把每次调用的 JSONL 记录追加到该文件 |
| `maxRecords` | `500` | 内存记录上限，超出后淘汰最旧记录 |

示例：

```yaml
- id: model-usage
  name: '@local/dsh-model-usage'
  config:
    maxRecords: 2000
    logPath: /home/user/.dsh/model-usage.jsonl
```

## 工作原理

插件在 `llm/stream`——所有流式模型调用的唯一边界——注册 waterfall 监听器，以旁路复制（tee）方式读取每个 chunk 而不改变流，把用量、完成原因与失败事实折叠成每次调用一条记录。浏览器面板轮询 Host 的 `/model-usage` JSON 路由。

需要 dsh 0.2.0 或更新版本（右侧栏标签页需要 right-sidebar 插槽；工具在任何含 `tools` 与 `llm` 服务的组合上可用）。
