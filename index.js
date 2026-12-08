/**
 * Model usage monitor: observes every streaming model call DSH dispatches
 * through the LLM service (custom model endpoints included) and exposes the
 * call activity and token/latency usage through the `model_usage` tool.
 *
 * The `llm/stream` waterfall listener tees each chunk stream without altering
 * it: usage, finish reason, and failure facts are folded into one record per
 * call, kept in a bounded in-memory ring, and optionally appended as JSONL.
 *
 * @module @local/dsh-model-usage
 */

import { randomUUID } from 'node:crypto'
import { appendFile } from 'node:fs/promises'

export const name = 'model-usage'
export const inject = ['tools', 'llm']

/** One settled model call, in plain JSON. */
function createRecord(options) {
  return {
    id: randomUUID(),
    startedAt: new Date().toISOString(),
    provider: options.provider,
    model: options.model,
    ...options.sessionId !== undefined ? { sessionId: String(options.sessionId) } : {},
    ...options.purpose !== undefined ? { purpose: options.purpose } : {},
    ...options.reasoningEffort !== undefined ? { reasoningEffort: String(options.reasoningEffort) } : {},
    ...options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {},
    messageCount: options.messages.length,
    firstTokenMs: undefined,
    durationMs: undefined,
    usage: undefined,
    finishReason: 'unknown',
    failure: undefined,
    outputTextLength: 0,
    toolCalls: 0,
  }
}

/** Format a token count for reports. */
function fmtTokens(value) {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—'
  if (value < 1000) return String(value)
  if (value < 1_000_000) return `${trimZero((value / 1000).toFixed(1))}k`
  return `${trimZero((value / 1_000_000).toFixed(1))}M`
}

function trimZero(text) {
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

/** Format a duration in milliseconds. */
function fmtMs(value) {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—'
  return `${trimZero((value / 1000).toFixed(1))}s`
}

/** One line per recent call. */
function recentLine(record) {
  const usage = record.usage
  const tokens = usage
    ? `in ${fmtTokens(usage.inputTokens)} out ${fmtTokens(usage.outputTokens)}`
    : 'tokens —'
  const detail = record.failure
    ? `${record.finishReason} (${record.failure.code})`
    : record.finishReason
  const firstToken = record.firstTokenMs === undefined ? '' : ` first token ${fmtMs(record.firstTokenMs)}`
  return `${record.startedAt}  ${record.provider}/${record.model}  ${detail}  ${tokens}  ${fmtMs(record.durationMs)}${firstToken}`
}

/** Aggregate records by provider/model route. */
function summarize(records) {
  const groups = new Map()
  for (const record of records) {
    const key = `${record.provider}/${record.model}`
    let group = groups.get(key)
    if (group === undefined) {
      group = {
        key,
        calls: 0,
        errors: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        durations: [],
        firstTokens: [],
      }
      groups.set(key, group)
    }
    group.calls += 1
    if (record.finishReason === 'error') group.errors += 1
    if (record.usage !== undefined) {
      group.input += record.usage.inputTokens || 0
      group.output += record.usage.outputTokens || 0
      group.cacheRead += record.usage.cacheReadTokens || 0
      group.cacheWrite += record.usage.cacheWriteTokens || 0
      group.reasoning += record.usage.reasoningTokens || 0
    }
    if (record.durationMs !== undefined) group.durations.push(record.durationMs)
    if (record.firstTokenMs !== undefined) group.firstTokens.push(record.firstTokenMs)
  }
  return [...groups.values()].sort((a, b) => b.calls - a.calls)
}

/** Build the report text for one tool action. */
function buildReport(ctx, action, records, providerFilter, provider, limit, logPath) {
  if (action === 'providers') {
    const routes = ctx.llm.listProviders()
    if (routes.length === 0) return 'No provider routes are registered in this DSH process yet.'
    const tracked = providerFilter.size === 0 ? null : providerFilter
    const lines = routes.map((route) => {
      const mark = tracked === null || tracked.has(route.id) ? 'tracked' : 'not tracked (outside providers filter)'
      return `- ${route.id} — ${route.name} [${mark}]`
    })
    return `Registered provider routes (${routes.length}):\n${lines.join('\n')}`
  }

  const filtered = provider === undefined ? records : records.filter((r) => r.provider === provider)
  if (filtered.length === 0) {
    return provider === undefined
      ? 'No model calls have been tracked yet in this process.'
      : `No tracked calls for provider "${provider}".`
  }

  if (action === 'recent') {
    const recent = [...filtered].reverse().slice(0, Math.max(1, limit))
    const header = `Recent model calls (${filtered.length} tracked, showing ${recent.length}, newest first):`
    return `${header}\n${recent.map(recentLine).join('\n')}`
  }

  // summary
  const groups = summarize(filtered)
  const totals = {
    calls: filtered.length,
    errors: filtered.filter((r) => r.finishReason === 'error').length,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
  }
  for (const record of filtered) {
    if (record.usage === undefined) continue
    totals.input += record.usage.inputTokens || 0
    totals.output += record.usage.outputTokens || 0
    totals.cacheRead += record.usage.cacheReadTokens || 0
    totals.cacheWrite += record.usage.cacheWriteTokens || 0
    totals.reasoning += record.usage.reasoningTokens || 0
  }
  const scope = provider === undefined
    ? `all tracked providers (${new Set(filtered.map((r) => r.provider)).size})`
    : `provider "${provider}"`
  const header = `Model usage summary — ${scope}, ${totals.calls} calls since process start`
  const rows = groups.map((group) => {
    const avg = group.durations.length
      ? Math.round(group.durations.reduce((a, b) => a + b, 0) / group.durations.length)
      : undefined
    return `${group.key.padEnd(44)} ${String(group.calls).padStart(5)}  ${String(group.errors).padStart(4)}  ${fmtTokens(group.input).padStart(7)}  ${fmtTokens(group.output).padStart(7)}  ${fmtTokens(group.cacheRead).padStart(7)}  ${fmtTokens(group.reasoning).padStart(6)}  ${fmtMs(avg)}`
  })
  const persistence = logPath === undefined
    ? 'Persistence: in-memory only (records reset when the process exits)'
    : `Persistence: JSONL log at ${logPath}`
  return [
    header,
    '',
    'provider/model                                  calls  errors    input    output   cacheR  reason  avg dur',
    ...rows,
    '',
    `totals: ${totals.calls} calls (${totals.errors} errors), input ${fmtTokens(totals.input)}, output ${fmtTokens(totals.output)}, cache read ${fmtTokens(totals.cacheRead)}, cache write ${fmtTokens(totals.cacheWrite)}, reasoning ${fmtTokens(totals.reasoning)}`,
    persistence,
  ].join('\n')
}

/**
 * Install the usage watcher and the `model_usage` tool.
 * @param ctx - plugin context owning the listener, records, and tool registration.
 * @param config - raw row config; validated here because local bundles stay
 * dependency-free (no Config schema export).
 */
export function apply(ctx, config = {}) {
  if (config.providers !== undefined && !Array.isArray(config.providers)) {
    throw new Error('model-usage: config.providers must be an array of provider route names')
  }
  const providers = Array.isArray(config.providers)
    ? config.providers.filter((provider) => typeof provider === 'string' && provider.length > 0)
    : []
  const maxRecords = Number.isFinite(config.maxRecords) && config.maxRecords > 0
    ? Math.floor(config.maxRecords)
    : 500
  const logPath = typeof config.logPath === 'string' && config.logPath.length > 0
    ? config.logPath
    : undefined
  const providerFilter = new Set(providers)
  const records = []

  /** Settle one call: push the record into the ring and append it to the log. */
  function recordUsage(record) {
    records.push(record)
    if (records.length > maxRecords) {
      records.splice(0, records.length - maxRecords)
    }
    if (logPath === undefined) return
    void appendFile(logPath, `${JSON.stringify(record)}\n`, 'utf8').catch((error) => {
      ctx.logger.warn(`model-usage: failed to append usage log: ${String(error)}`)
    })
  }

  /** Whether this provider route falls inside the configured filter. */
  function shouldTrack(provider) {
    return providerFilter.size === 0 || providerFilter.has(provider)
  }

  // Waterfall around every streaming model call: observe chunks, never alter them.
  const disposeListener = ctx.on('llm/stream', async function* (options, next) {
    if (!shouldTrack(options.provider)) return yield* next()
    const startedAt = Date.now()
    const record = createRecord(options)
    const toolCallIds = new Set()
    let firstChunkAt = undefined
    try {
      for await (const chunk of next()) {
        if (firstChunkAt === undefined) {
          firstChunkAt = Date.now()
          record.firstTokenMs = firstChunkAt - startedAt
        }
        if (chunk.type === 'usage') {
          record.usage = {
            ...chunk.usage.inputTokens !== undefined ? { inputTokens: chunk.usage.inputTokens } : {},
            ...chunk.usage.outputTokens !== undefined ? { outputTokens: chunk.usage.outputTokens } : {},
            ...chunk.usage.totalTokens !== undefined ? { totalTokens: chunk.usage.totalTokens } : {},
            ...chunk.usage.cacheReadTokens !== undefined ? { cacheReadTokens: chunk.usage.cacheReadTokens } : {},
            ...chunk.usage.cacheWriteTokens !== undefined ? { cacheWriteTokens: chunk.usage.cacheWriteTokens } : {},
            ...chunk.usage.reasoningTokens !== undefined ? { reasoningTokens: chunk.usage.reasoningTokens } : {},
          }
        } else if (chunk.type === 'finish') {
          record.finishReason = chunk.reason.kind
          if (chunk.reason.kind === 'aborted' || chunk.reason.kind === 'error') {
            record.failure = {
              ...chunk.reason.failure.code !== undefined ? { code: chunk.reason.failure.code } : {},
              ...chunk.reason.failure.message !== undefined ? { message: chunk.reason.failure.message } : {},
              ...chunk.reason.failure.status !== undefined ? { status: chunk.reason.failure.status } : {},
            }
          }
        } else if (chunk.type === 'text-delta') {
          record.outputTextLength += chunk.text.length
        } else if (chunk.type === 'tool-call-delta') {
          toolCallIds.add(chunk.id)
        }
        yield chunk
      }
    } catch (error) {
      record.finishReason = 'error'
      record.failure = {
        code: 'STREAM_ERROR',
        message: error instanceof Error ? error.message : String(error),
      }
      throw error
    } finally {
      record.durationMs = Date.now() - startedAt
      record.toolCalls = toolCallIds.size
      recordUsage(record)
    }
  })

  const unregisterTool = ctx.tools.register({
    name: 'model_usage',
    description: [
      'Report model-call activity and resource usage for this DSH process.',
      'Every streaming model call is tracked — including custom model endpoints — with its provider, model, token usage, latency, and outcome.',
      'Actions: "summary" totals grouped by provider/model; "recent" lists the latest per-call records; "providers" lists the currently registered model routes.',
      'Optional "provider" restricts summary/recent to one route; "limit" caps recent records (default 20, max 100).',
      'Failed calls appear with their failure code, so usage reports also cover error and rate-limit activity.',
    ].join(' '),
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['summary', 'recent', 'providers'],
        description: 'What to report: "summary" for usage totals, "recent" for the latest calls, "providers" for registered model routes.',
      },
      provider: {
        type: 'string',
        description: 'Restrict summary/recent to one provider route (matches the provider id exactly). Omit for all providers.',
      },
      limit: {
        type: 'number',
        description: 'Max records for recent (default 20, max 100).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          report: { type: 'string', description: 'The formatted usage report.' },
          records: { type: 'array', description: 'The recent records behind the report, newest first (recent action only).' },
        },
        required: ['report'],
      },
      render: (args, value) => [{ type: 'text', text: value.report }],
    },
    async execute(args) {
      const action = args.action
      if (action !== 'summary' && action !== 'recent' && action !== 'providers') {
        throw new Error('invalid action: expected "summary", "recent", or "providers"')
      }
      const provider = typeof args.provider === 'string' && args.provider.length > 0 ? args.provider : undefined
      let limit = 20
      if (args.limit !== undefined) {
        if (!Number.isFinite(args.limit) || args.limit <= 0) {
          throw new Error('invalid limit: expected a positive number')
        }
        limit = Math.min(Math.floor(args.limit), 100)
      }
      const report = buildReport(ctx, action, records, providerFilter, provider, limit, logPath)
      const value = { report }
      if (action === 'recent') {
        const recent = provider === undefined
          ? records
          : records.filter((r) => r.provider === provider)
        value.records = [...recent].reverse().slice(0, limit).map((record) => {
          const clean = {}
          for (const [key, field] of Object.entries(record)) {
            if (field !== undefined) clean[key] = field
          }
          return clean
        })
      }
      return value
    },
  })

  ctx.effect(() => () => {
    disposeListener()
    unregisterTool()
  }, 'model-usage: dispose listener and tool')

  // Serve the same usage data to the browser panel over one exact JSON route.
  ctx.inject(['webServer'], (routeCtx) => {
    routeCtx.effect(() => routeCtx.webServer.register({
      kind: 'exact',
      path: '/model-usage',
      resource: async () => new Response(JSON.stringify(usagePayload(ctx, records, providerFilter, logPath)), {
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      }),
    }), 'model-usage: usage route')
  })
}

/** JSON payload shared by the browser panel. */
function usagePayload(ctx, records, providerFilter, logPath) {
  const groups = summarize(records)
  const recent = [...records].reverse().slice(0, 20).map((record) => {
    const clean = {}
    for (const [key, field] of Object.entries(record)) {
      if (field !== undefined) clean[key] = field
    }
    return clean
  })
  const totals = {
    calls: records.length,
    errors: records.filter((r) => r.finishReason === 'error').length,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
  }
  for (const record of records) {
    if (record.usage === undefined) continue
    totals.input += record.usage.inputTokens || 0
    totals.output += record.usage.outputTokens || 0
    totals.cacheRead += record.usage.cacheReadTokens || 0
    totals.cacheWrite += record.usage.cacheWriteTokens || 0
    totals.reasoning += record.usage.reasoningTokens || 0
  }
  return {
    providers: safeProviders(ctx),
    groups,
    recent,
    totals,
    persistence: logPath === undefined ? 'memory' : 'jsonl',
  }
}

/** Detached provider route list; degrades to [] when the service is unavailable. */
function safeProviders(ctx) {
  try {
    return ctx.llm.listProviders()
  } catch {
    return []
  }
}
