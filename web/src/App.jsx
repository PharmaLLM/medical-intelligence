import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { post, request } from './lib/api.js'
import { cx, readyCount, roleLabels } from './lib/format.js'
import { WorkspaceContext, derive } from './lib/workspace.jsx'
import { Avatar, Button, Empty, Icon, Skeleton, useFeedback } from './ui/index.jsx'
import { Accounts, Login } from './views/Accounts.jsx'
import Agent from './views/Agent.jsx'
import Briefs from './views/Briefs.jsx'
import Evidence from './views/Evidence.jsx'
import Monitor from './views/Monitor.jsx'
import Owner from './views/Owner.jsx'
import Quality from './views/Quality.jsx'
import Queue from './views/Queue.jsx'

const views = {
  queue: { label: '待审工作台', icon: 'inbox', View: Queue },
  agent: { label: 'Agent 运行', icon: 'spark', View: Agent, show: ({ ws }) => ws.agent },
  monitor: { label: '监测与来源', icon: 'pulse', View: Monitor },
  evidence: { label: '证据库', icon: 'library', View: Evidence },
  briefs: { label: '医学简报', icon: 'brief', View: Briefs },
  quality: { label: '复核质量与更正', icon: 'chart', View: Quality },
  owner: { label: '负责人视图', icon: 'gauge', View: Owner, show: ({ allowed }) => allowed('admin', 'signer', 'reviewer') },
  accounts: { label: '团队账号', icon: 'users', View: Accounts, show: ({ ws }) => ws.actor?.role === 'admin' }
}

function initialRoute() {
  const query = new URLSearchParams(location.search)
  if (query.has('brief')) return { view: 'briefs', params: { briefId: Number(query.get('brief')) }, key: 0 }
  if (query.has('correction')) return { view: 'quality', params: { correctionId: query.get('correction') }, key: 0 }
  return { view: 'queue', params: { eventId: query.get('event') || undefined }, key: 0 }
}

class Boundary extends Component {
  state = {}
  static getDerivedStateFromError(error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return <div className="card"><Empty icon="alert" action={<Button onClick={() => this.setState({ error: null })}>重新载入</Button>}>
      页面渲染出错：{this.state.error.message}</Empty></div>
  }
}

export default function App() {
  const [ws, setWs] = useState(null)
  const [gate, setGate] = useState(null)
  const [fatal, setFatal] = useState(null)
  const [route, setRoute] = useState(initialRoute)
  const [connectivity, setConnectivity] = useState([])
  const [checking, setChecking] = useState(false)
  const session = useRef({})
  const { notify, fail } = useFeedback()

  const showGate = useCallback(async () => {
    setWs(null)
    setGate(await request('/api/health').catch(() => ({})))
  }, [])

  const refresh = useCallback(async () => {
    try {
      const summary = await request('/api/workspace/summary')
      setWs(summary)
      setGate(null)
      return summary
    } catch (error) {
      if (error.status === 401) await showGate()
      throw error
    }
  }, [showGate])

  const boot = useCallback(() => {
    setFatal(null)
    refresh().catch(error => { if (error.status !== 401) setFatal(error) })
  }, [refresh])
  useEffect(boot, [boot])

  const go = useCallback((view, params = {}) => {
    setRoute(prev => ({ view, params, key: prev.key + 1 }))
    window.scrollTo(0, 0)
  }, [])

  const checkConnections = useCallback(async () => {
    setChecking(true)
    try {
      const result = await post('/api/agent/check', {})
      setConnectivity(result)
      return result
    } finally {
      setChecking(false)
    }
  }, [])

  const context = useMemo(() => ws && {
    ws, ...derive(ws), refresh, go, notify, fail, session: session.current,
    connectivity, checking, checkConnections,
    openEvent: eventId => {
      Object.assign(session.current, { filter: 'all', domain: 'all', queuePage: 1, queueSearch: '' })
      go('queue', { eventId })
    }
  }, [ws, refresh, go, notify, fail, connectivity, checking, checkConnections])

  async function logout() {
    try {
      await post('/api/logout', {})
      session.current = {}
      setConnectivity([])
      setRoute({ view: 'queue', params: {}, key: 0 })
      await showGate()
    } catch (error) {
      fail(error)
    }
  }

  if (gate) return <Login health={gate} onEnter={refresh} />
  if (fatal) return <Empty icon="alert" className="mt-24" action={<Button onClick={boot}>重试</Button>}>{fatal.message}</Empty>
  if (!context) return <main className="mx-auto max-w-[1680px] p-6"><Skeleton /></main>

  const visible = Object.entries(views).filter(([, view]) => !view.show || view.show(context))
  const current = visible.some(([id]) => id === route.view) ? route.view : 'queue'
  const { View } = views[current]
  const ready = readyCount(ws.counts)

  async function onMode() {
    if (!ws.agent) return
    go('agent')
    if (!context.allowed('admin', 'analyst') || checking) return
    try {
      const result = await checkConnections()
      const ok = result.length && result.every(item => item.ready)
      notify(ok ? '连接检查通过' : '部分连接待核实', ok ? 'ok' : 'danger')
    } catch (error) {
      fail(error)
    }
  }

  const modeLabel = ws.agent?.mode === 'live'
    ? (ws.agent.connections?.some(item => item.id === 'public-sources') ? '在线公开主通道' : '在线医学 MCP') : '离线演练'
  const health = !connectivity.length ? ['bg-slate-400', '连接未检查']
    : connectivity.every(item => item.ready) ? ['bg-emerald-500', '连接检查通过'] : ['bg-amber-500', '连接待核实']

  return (
    <WorkspaceContext.Provider value={context}>
      <header className="sticky top-0 z-40 border-b border-line bg-white/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-x-4 px-4 desk:h-14 desk:flex-nowrap lg:px-6">
          <div className="flex h-14 shrink-0 items-center gap-2.5">
            <span className="grid size-7 place-items-center rounded-lg bg-gradient-to-br from-blue-600 to-shell text-white shadow-sm">
              <Icon name="brand" size={15} strokeWidth={2.2} />
            </span>
            <strong className="text-[14.5px] font-semibold tracking-tight whitespace-nowrap desk:max-xl:sr-only">医学情报工作台</strong>
          </div>

          <nav aria-label="工作台视图" className="order-last -mx-2 flex w-[calc(100%+1rem)] min-w-0 items-stretch gap-0.5 overflow-x-auto px-2 [scrollbar-width:none] desk:order-none desk:mx-0 desk:h-14 desk:w-auto desk:flex-1 desk:px-0">
            {visible.map(([id, view]) => {
              const active = id === current
              return (
                <button key={id} type="button" aria-current={active ? 'page' : undefined} onClick={() => go(id)}
                  className={cx('relative flex h-11 shrink-0 items-center gap-1.5 px-2.5 text-[13.5px] font-medium whitespace-nowrap transition-colors desk:h-auto',
                    active ? 'text-accent' : 'text-ink-2 hover:text-ink')}>
                  <Icon name={view.icon} size={15} className="desk:max-wide:hidden" />
                  {view.label}
                  {id === 'briefs' && ready > 0 && <span className="rounded-full bg-accent px-1.5 text-[11px] leading-[18px] font-semibold text-white">{ready}</span>}
                  <span className={cx('absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent transition-all duration-200 ease-out-soft', active ? 'scale-x-100 opacity-100' : 'scale-x-50 opacity-0')} />
                </button>
              )
            })}
          </nav>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button type="button" id="mode" onClick={onMode} disabled={!ws.agent}
              title={`${health[1]}${ws.agent ? (context.allowed('admin', 'analyst') ? '，点击检查连接' : '，点击查看连接') : ''}`}
              className="flex h-8 items-center gap-2 rounded-full border border-line bg-white px-3 text-[12.5px] font-medium text-ink-2 shadow-card transition hover:border-line-strong disabled:opacity-100">
              <i className={cx('size-2 rounded-full', checking ? 'animate-pulse bg-blue-500' : cx(health[0], 'animate-breathe'))} />
              <span className="max-sm:sr-only">{checking ? '检查中…' : modeLabel}</span>
              <span className="sr-only">{health[1]}</span>
            </button>
            {ws.actor && <>
              <div className="flex items-center gap-2 border-l border-line pl-3" title={`${ws.actor.name} · ${roleLabels[ws.actor.role]}`}>
                <Avatar name={ws.actor.name} />
                <div className="hidden leading-tight sm:block">
                  <div className="max-w-28 truncate text-[12.5px] font-medium">{ws.actor.name}</div>
                  <div className="text-[11px] text-ink-3">{roleLabels[ws.actor.role]}</div>
                </div>
              </div>
              <Button variant="ghost" size="sm" icon="logout" aria-label="退出" title="退出" onClick={logout} />
            </>}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1680px] px-4 py-5 lg:px-6">
        <Boundary key={route.key}>
          <div className="animate-fade"><View params={route.params} /></div>
        </Boundary>
      </main>
    </WorkspaceContext.Provider>
  )
}
