# @local/dsh-model-usage

[![dsh](https://img.shields.io/badge/dsh-plugin-dsh-3d5fe0)](https://github.com/topics/dsh-plugin)

English | [中文](README.zh.md)

Monitor every model call DSH streams — **including custom model endpoints** — and see call activity and resource usage: provider, model, token usage (input / output / cache read / reasoning), latency (first token, total), finish reason, and failure codes.

## What you get

- **A right-sidebar "Model usage" tab** in the web GUI: live totals, per-route breakdown, and recent call records; auto-refreshes every 5 seconds.
- **A `model_usage` tool** for the agent: `summary` (totals by provider/model), `recent` (latest per-call records), `providers` (registered model routes).

Only call metadata and token counts are recorded — no request content ever leaves the process.

## Install

```sh
dsh plugin --profile <profile> add https://github.com/<owner>/dsh-model-usage
```

Or install from a local directory during development:

```sh
dsh plugin --profile <profile> add /path/to/dsh-model-usage
```

Then enable the plugin row in **Plugins**.

## Configuration

The row's `config` accepts:

| Field | Default | Meaning |
|---|---|---|
| `providers` | `[]` (all) | Restrict tracking to these provider route names; empty tracks every provider |
| `logPath` | unset | Append one JSONL record per settled call to this file |
| `maxRecords` | `500` | In-memory record cap; oldest records drop past it |

Example:

```yaml
- id: model-usage
  name: '@local/dsh-model-usage'
  config:
    maxRecords: 2000
    logPath: /home/user/.dsh/model-usage.jsonl
```

## How it works

The plugin registers a waterfall listener on `llm/stream` — the one boundary every streaming model call crosses — and tees each chunk without altering the stream, folding usage, finish reason, and failure facts into one record per call. The browser panel polls the Host's `/model-usage` JSON route.

Requires dsh 0.2.0 or newer (the sidebar tab needs the right-sidebar slot; the tool works on any composition with `tools` and `llm` services).
