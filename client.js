/**
 * Browser half of the model usage monitor: a right-sidebar "Model usage" tab
 * that polls the Host's /model-usage route and renders call activity and
 * token/latency usage. React comes from the browser module table; styles use
 * the host theme tokens.
 *
 * @module @local/dsh-model-usage/client
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-model-usage',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React

    const TAB_ID = 'model-usage'
    const ROUTE_SEGMENT = '/model-usage'

    /** Mount prefix of the app ('' under Electron file://, the pathname in browsers). */
    function mountPrefixOf(baseURI) {
      if (baseURI === undefined || baseURI === '') return ''
      try {
        const url = new URL(baseURI)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
        return url.pathname.replace(/\/+$/, '')
      } catch {
        return ''
      }
    }
    const ROUTE = mountPrefixOf(typeof document === 'undefined' ? undefined : document.baseURI) + ROUTE_SEGMENT

    const zh = {
      tabTitle: '模型用量',
      tabGuide: '查看本进程内每一次模型调用的用量：token、时延与调用结果，含自定义模型接入。',
      loading: '加载中…',
      empty: '本进程还没有已记录的模型调用。发起一次对话后即可看到用量。',
      failed: '无法加载用量数据',
      calls: '次调用',
      errors: '错误',
      input: '输入',
      output: '输出',
      cacheRead: '缓存读',
      avgDuration: '平均时延',
      recent: '最近调用',
      noRecent: '暂无调用记录',
      updated: '更新于',
      refreshHint: '每 5 秒自动刷新',
      finishStop: '完成',
      finishToolCalls: '工具调用',
      finishMaxTokens: '达到上限',
      finishAborted: '已中止',
      finishError: '失败',
      finishUnknown: '未知',
      routesTitle: '按路由汇总',
      providersTitle: '已注册路由',
    }
    const en = {
      tabTitle: 'Model usage',
      tabGuide: 'Usage of every model call in this process: tokens, latency, and outcome, including custom model endpoints.',
      loading: 'Loading…',
      empty: 'No model calls tracked yet in this process. Start a conversation to see usage.',
      failed: 'Failed to load usage data',
      calls: 'calls',
      errors: 'errors',
      input: 'input',
      output: 'output',
      cacheRead: 'cache read',
      avgDuration: 'avg dur',
      recent: 'Recent calls',
      noRecent: 'No call records yet',
      updated: 'updated',
      refreshHint: 'refreshes every 5s',
      finishStop: 'stop',
      finishToolCalls: 'tool-calls',
      finishMaxTokens: 'max-tokens',
      finishAborted: 'aborted',
      finishError: 'error',
      finishUnknown: 'unknown',
      routesTitle: 'By route',
      providersTitle: 'Registered routes',
    }

    /** Localized label for one finish reason. */
    function finishLabel(t, reason) {
      switch (reason) {
        case 'stop': return t('finishStop')
        case 'tool-calls': return t('finishToolCalls')
        case 'max-tokens': return t('finishMaxTokens')
        case 'aborted': return t('finishAborted')
        case 'error': return t('finishError')
        default: return t('finishUnknown')
      }
    }

    /** Format a token count. */
    function fmtTokens(value) {
      if (value === undefined || value === null || !Number.isFinite(value)) return '—'
      if (value < 1000) return String(value)
      if (value < 1e6) return `${trimZero((value / 1000).toFixed(1))}k`
      return `${trimZero((value / 1e6).toFixed(1))}M`
    }

    function trimZero(text) {
      return text.endsWith('.0') ? text.slice(0, -2) : text
    }

    /** Format a duration in milliseconds. */
    function fmtMs(value) {
      if (value === undefined || value === null || !Number.isFinite(value)) return '—'
      return `${trimZero((value / 1000).toFixed(1))}s`
    }

    /** Tab and guide glyph: three ascending usage bars. */
    function UsageIcon() {
      return h('svg', {
        viewBox: '0 0 36 36', width: 16, height: 16, 'aria-hidden': true,
        style: { display: 'block' },
      }, [
        h('rect', { x: 7, y: 20, width: 5, height: 9, rx: 1.6, fill: 'currentColor' }),
        h('rect', { x: 15.5, y: 14, width: 5, height: 15, rx: 1.6, fill: 'currentColor' }),
        h('rect', { x: 24, y: 8, width: 5, height: 21, rx: 1.6, fill: 'currentColor' }),
      ])
    }

    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: 12, padding: 12, color: 'var(--dsw-alias-label-primary)', fontSize: 12 },
      header: { display: 'flex', alignItems: 'center', gap: 6 },
      headerTitle: { fontWeight: 600, fontSize: 13 },
      headerMeta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
      card: { display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)' },
      totalsRow: { display: 'flex', flexWrap: 'wrap', gap: 8 },
      stat: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 64 },
      statValue: { fontSize: 14, fontWeight: 600 },
      statLabel: { color: 'var(--dsw-alias-label-secondary)', fontSize: 10 },
      groupRow: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
      groupKey: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      groupStats: { flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' },
      errorText: { color: 'var(--dsw-alias-state-error-primary)' },
      muted: { color: 'var(--dsw-alias-label-secondary)' },
      recentRow: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' },
      recentHead: { display: 'flex', justifyContent: 'space-between', gap: 8 },
      recentKey: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      recentMeta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11, fontVariantNumeric: 'tabular-nums' },
      sectionTitle: { fontWeight: 600, fontSize: 12 },
    }

    function UsagePanel({ t }) {
      const [data, setData] = useState(null)
      const [failed, setFailed] = useState(null)

      useEffect(() => {
        let alive = true
        const load = () => fetch(ROUTE, { cache: 'no-store' })
          .then((res) => {
            if (!res.ok) throw new Error(String(res.status))
            return res.json()
          })
          .then((body) => {
            if (alive) { setData(body); setFailed(null) }
          })
          .catch((error) => {
            if (alive) setFailed(error instanceof Error ? error.message : String(error))
          })
        load()
        const timer = setInterval(load, 5000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [])

      if (failed !== null && data === null) {
        return h('div', { style: styles.root }, [
          h('div', { style: { ...styles.statLabel, ...styles.errorText } }, `${t('failed')}: ${failed}`),
        ])
      }
      if (data === null) {
        return h('div', { style: styles.root }, h('div', { style: styles.muted }, t('loading')))
      }

      const { totals, groups, recent, providers } = data
      return h('div', { style: styles.root }, [
        h('div', { style: styles.header }, [
          UsageIcon(),
          h('span', { style: styles.headerTitle }, t('tabTitle')),
        ]),
        h('div', { style: styles.headerMeta }, [
          `${t('calls')} ${totals.calls} · ${t('errors')} ${totals.errors} · ${t('updated')} ${new Date().toLocaleTimeString()}`,
          ` · ${t('refreshHint')}`,
        ]),
        totals.calls === 0
          ? h('div', { style: styles.card }, h('div', { style: styles.muted }, t('empty')))
          : [
            h('div', { style: styles.card }, [
              h('div', { style: styles.totalsRow }, [
                h('div', { style: styles.stat }, [
                  h('span', { style: styles.statValue }, String(totals.calls)),
                  h('span', { style: styles.statLabel }, t('calls')),
                ]),
                h('div', { style: styles.stat }, [
                  h('span', { style: styles.statValue }, fmtTokens(totals.input)),
                  h('span', { style: styles.statLabel }, t('input')),
                ]),
                h('div', { style: styles.stat }, [
                  h('span', { style: styles.statValue }, fmtTokens(totals.output)),
                  h('span', { style: styles.statLabel }, t('output')),
                ]),
                h('div', { style: styles.stat }, [
                  h('span', { style: styles.statValue }, fmtTokens(totals.cacheRead)),
                  h('span', { style: styles.statLabel }, t('cacheRead')),
                ]),
              ]),
              h('div', { style: styles.sectionTitle }, t('routesTitle')),
              ...groups.map((group) => h('div', { key: group.key, style: styles.groupRow }, [
                h('span', { style: styles.groupKey, title: group.key }, group.key),
                h('span', { style: styles.groupStats }, [
                  `${group.calls} · ${fmtTokens(group.input)}/${fmtTokens(group.output)} · ${fmtMs(group.durations.length ? Math.round(group.durations.reduce((a, b) => a + b, 0) / group.durations.length) : undefined)}`,
                ]),
              ])),
            ]),
            h('div', { style: styles.card }, [
              h('div', { style: styles.sectionTitle }, t('recent')),
              recent.length === 0
                ? h('div', { style: styles.muted }, t('noRecent'))
                : recent.map((record) => h('div', { key: record.startedAt + record.provider, style: styles.recentRow }, [
                  h('div', { style: styles.recentHead }, [
                    h('span', { style: styles.recentKey, title: `${record.provider}/${record.model}` }, `${record.provider}/${record.model}`),
                    h('span', { style: styles.recentMeta }, finishLabel(t, record.finishReason)),
                  ]),
                  h('span', { style: styles.recentMeta }, [
                    record.usage
                      ? `${t('input')} ${fmtTokens(record.usage.inputTokens)} · ${t('output')} ${fmtTokens(record.usage.outputTokens)} · ${fmtMs(record.durationMs)}`
                      : fmtMs(record.durationMs),
                    record.failure ? ` · ${record.failure.code}` : '',
                  ]),
                ])),
            ]),
          ],
        providers.length > 0 ? h('div', { style: styles.headerMeta }, [
          `${t('providersTitle')}: ${providers.map((provider) => provider.id).join(', ')}`,
        ]) : null,
      ])
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('modelUsage', { zh, en }), 'model-usage: dictionaries')
        const t = ctx.locale.bind('modelUsage')
        const tabs = ctx.get?.('sidebarRightTabs')
        const disposeTab = tabs?.register?.({
          id: TAB_ID,
          kind: TAB_ID,
          priority: 'extension',
          title: () => t('tabTitle'),
          guide: [{
            id: TAB_ID,
            order: 400,
            title: () => t('tabTitle'),
            description: () => t('tabGuide'),
            icon: UsageIcon,
          }],
        })
        ctx.slots.inject('sidebar.right.pane.tab', function* () {
          yield ctx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            order: 100,
          }, () => h(UsagePanel, { t }))
        })
        ctx.effect(() => () => disposeTab?.(), 'model-usage: dispose tab')
      },
    }
  },
})
