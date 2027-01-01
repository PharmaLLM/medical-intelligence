import { useCallback, useEffect, useRef, useState } from 'react'
import { readDetail, request } from '../lib/api.js'
import { cx, originLabel, queueQuery, readyCount, replayRoleText, scrollBehavior } from '../lib/format.js'
import { useData, useSession, useWorkspace } from '../lib/workspace.jsx'
import { Badge, Button, Empty, Icon, LinkButton, Metrics, Modal, Options, Pager, StatusBadge, overlayOpen } from '../ui/index.jsx'
import { Deadline, IssuesBanner, Loaded } from '../ui/shared.jsx'
import { EventDetail, SourcePanel } from './EventDetail.jsx'
import { Guide } from './Guide.jsx'
import { ReviewPanel, SupplementPanel, needsMySupplement } from './ReviewPanel.jsx'

const filters = { all: '全部状态', pending: '待审', ready: '待签发', needs_evidence: '待补检', published: '已签发', excluded: '已排除' }
const narrow = () => window.matchMedia('(max-width: 1050px)').matches

function responsible(item) {
  if (item.status === 'needs_evidence') return item.supplement && !item.supplement.closedAt ? item.supplement.assigneeName : 'BD 人员'
  return { pending: '医学复核人', approved: '签发人', revised: '签发人' }[item.status]
}

const barColors = { pending: 'bg-blue-500', needs_evidence: 'bg-amber-500', approved: 'bg-violet-500', revised: 'bg-violet-500', published: 'bg-teal-500', excluded: 'bg-slate-300' }

function QueueCard({ item, active, onSelect }) {
  const study = useWorkspace().study(item.study)
  const who = responsible(item)
  const closed = ['published', 'excluded'].includes(item.status)
  const urgent = ['当日核实', '优先复核'].includes(item.priority)
  const critical = !closed && (item.priority === '当日核实' || item.escalated || item.conflict)
  const task = item.supplement && !item.supplement.closedAt ? item.supplement : null
  return (
    <button type="button" data-event={item.id} aria-pressed={active} onClick={() => onSelect(item.id)}
      title={[originLabel(item), item.priorityReason].filter(Boolean).join(' · ')}
      className={cx('relative block w-full overflow-hidden rounded-lg border py-2.5 pr-3 pl-4 text-left transition duration-150',
        active ? 'border-accent/50 bg-accent-tint/70 shadow-raised' : 'border-line bg-white hover:border-line-strong hover:shadow-card')}>
      <span aria-hidden="true" className={cx('absolute inset-y-0 left-0 w-[3px]', critical ? 'bg-rose-500' : barColors[item.status])} />
      <span className="flex items-center gap-1.5 text-[12.5px]">
        <span className="truncate font-semibold">{study.name}</span>
        <span className="truncate text-ink-3">{study.domain}</span>
        <span className="ml-auto"><StatusBadge status={item.status} /></span>
      </span>
      <strong className="mt-1.5 line-clamp-2 text-[13.5px] leading-snug font-semibold">{item.title}</strong>
      <span className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-ink-3">
        {who && <span className="inline-flex items-center gap-1" title="责任人"><Icon name="user" size={12} />{replayRoleText(item, who)}</span>}
        {task ? <Deadline task={task} short /> : <span className="inline-flex items-center gap-1"><Icon name="calendar" size={12} />{item.date}</span>}
        {item.priority && (urgent && !closed
          ? <Badge tone={item.priority === '当日核实' ? 'danger' : 'warn'} className="px-1.5 text-[11px]">{item.priority}</Badge>
          : <span>{item.priority}</span>)}
        {item.escalated && <Badge tone="danger" icon="alert" className="px-1.5 text-[11px]">已升级 · 来源有勘误</Badge>}
        {item.relatedCount > 0 && <Badge className="px-1.5 text-[11px]" title={`另有 ${item.relatedCount} 条同研究披露`}>+{item.relatedCount} 披露</Badge>}
      </span>
    </button>
  )
}

const shortcuts = [[['J', 'K'], '切换下一条 / 上一条'], [['1', '4'], '预选复核决定'], [['/'], '搜索队列'], [['?'], '显示快捷键'], [['Esc'], '关闭抽屉或弹窗']]

export default function Queue({ params }) {
  const { ws, domains, study, go, refresh } = useWorkspace()
  const [filter, setFilter] = useSession('filter', 'all')
  const [domain, setDomain] = useSession('domain', 'all')
  const [page, setPage] = useSession('queuePage', 1)
  const [search, setSearch] = useSession('queueSearch', '')
  const [eventId, setEventId] = useSession('eventId', undefined)
  const [directId, setDirectId] = useState(params.eventId)
  const [help, setHelp] = useState(false)
  const wanted = useRef(params.eventId || eventId)
  const searchRef = useRef(null)
  const reviewRef = useRef(null)
  const listRef = useRef(null)
  const detailRef = useRef(null)

  const resource = useData(async () => {
    const query = queueQuery(ws.actor, filter, domain, page)
    let queue = await request(`/api/events?${query}`)
    if (!queue.items.length && queue.page > 1) {
      query.set('page', Math.max(1, Math.ceil(queue.total / queue.limit)))
      queue = await request(`/api/events?${query}`)
    }
    const event = await readDetail('events', wanted.current || queue.items[0]?.id)
    wanted.current = event?.id
    setEventId(event?.id)
    return { queue, event }
  }, [filter, domain, page])
  const { data, reload, mutate } = resource

  const select = useCallback(async id => {
    wanted.current = id
    setEventId(id)
    try {
      const event = await readDetail('events', id)
      if (wanted.current === id) mutate(prev => ({ ...prev, event }))
    } catch { reload() }
  }, [mutate, reload, setEventId])

  function applyFilter({ nextFilter = filter, nextDomain = domain, nextPage = 1 }) {
    setDirectId(undefined)
    wanted.current = undefined
    setFilter(nextFilter); setDomain(nextDomain); setPage(nextPage)
    if (listRef.current) listRef.current.scrollTop = 0
  }

  // Keep the queue and counters current without disturbing an open review.
  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.hidden) return
      try {
        const [, queue] = await Promise.all([refresh(), request(`/api/events?${queueQuery(ws.actor, filter, domain, page)}`)])
        if (!wanted.current && queue.items.length && !document.activeElement?.closest('form')) return reload()
        mutate(prev => JSON.stringify(prev.queue) === JSON.stringify(queue) ? prev : { ...prev, queue })
      } catch { /* The next poll retries. */ }
    }, 15000)
    return () => clearInterval(timer)
  }, [filter, domain, page])

  const term = search.trim().toLowerCase()
  const items = (data?.queue.items || []).filter(item => !term ||
    [item.title, item.study, study(item.study).name, study(item.study).domain, item.type, item.priority].some(v => String(v || '').toLowerCase().includes(term)))
  const listed = items.some(item => item.id === eventId)

  function updateSearch(value) {
    setDirectId(undefined)
    setSearch(value)
  }

  useEffect(() => {
    function onKey(event) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || overlayOpen()) return
      if (event.target.closest?.('input, textarea, select, [contenteditable]')) return
      const key = event.key.toLowerCase()
      if (key === 'j' || key === 'k') {
        if (!items.length) return
        const index = items.findIndex(item => item.id === wanted.current)
        const next = items[Math.max(0, Math.min(items.length - 1, index + (key === 'j' ? 1 : -1)))]
        if (next.id !== wanted.current) select(next.id)
        listRef.current?.querySelector(`[data-event="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() })
      } else if (key === '/') {
        event.preventDefault(); searchRef.current?.focus()
      } else if (key === '?' || key === '？') {
        setHelp(true)
      } else if (/^[1-4]$/.test(key)) {
        reviewRef.current?.chooseIndex(Number(key) - 1)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  async function afterReview(id) {
    await refresh()
    const following = items.find(item => item.id !== id && item.status === 'pending')?.id
    wanted.current = following || id
    await reload()
    if (following) window.scrollTo(0, 0)
    return following
  }
  async function afterChange(resetFilter) {
    await refresh()
    if (resetFilter && filter !== 'all') setFilter('all')
    else await reload()
  }

  const filtered = filter !== 'all' || domain !== 'all'
  const role = ws.actor?.role
  const emptyText = filtered ? '此筛选暂无情报，可切换其他状态或领域。'
    : role === 'analyst' || role === 'admin' ? '还没有情报。按任务卡启动一次检索，或先查看各来源的覆盖情况。'
    : role === 'reviewer' ? '当前没有待复核的条目。BD 人员送审后会出现在这里。'
    : role === 'signer' ? '当前没有待签发条目。复核通过后会出现在「医学简报」。' : '此筛选暂无情报。'
  const emptyAction = filtered ? <Button onClick={() => applyFilter({ nextFilter: 'all', nextDomain: 'all' })}>清除筛选</Button>
    : role === 'analyst' || role === 'admin' ? <>{ws.agent && <Button variant="primary" icon="play" onClick={() => go('agent')}>启动检索</Button>}<LinkButton onClick={() => go('monitor')}>查看覆盖</LinkButton></>
    : role === 'signer' ? <LinkButton onClick={() => go('briefs')}>打开医学简报</LinkButton>
    : role === 'reviewer' ? <LinkButton onClick={() => go('evidence')}>查看或确认基线</LinkButton> : null

  const metric = (label, value, tone, target) => ({ label, value, tone, active: filter === target,
    onClick: () => applyFilter({ nextFilter: filter === target ? 'all' : target }) })

  return <>
    <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-3">
      <h1 className="text-[20px] font-semibold tracking-tight">待审工作台</h1>
      <Metrics items={[
        metric('待审', ws.counts.pending || 0, 'accent', 'pending'),
        metric('待补检', ws.counts.needs_evidence || 0, 'warn', 'needs_evidence'),
        metric('待签发', readyCount(ws.counts), 'violet', 'ready')
      ]} />
      <div className="ml-auto flex items-center gap-2 max-sm:w-full">
        <div className="relative max-sm:flex-1 sm:w-64">
          <Icon name="search" size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input ref={searchRef} type="search" value={search} onChange={event => updateSearch(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') { updateSearch(''); event.currentTarget.blur() } }}
            placeholder="搜索本页的研究、标题或登记号" aria-label="搜索本页队列" className="pr-8! pl-9!" />
          {!search && <kbd className="absolute top-1/2 right-2.5 -translate-y-1/2 max-sm:hidden">/</kbd>}
        </div>
        <Button icon="keyboard" aria-label="快捷键" title="快捷键（?）" onClick={() => setHelp(true)} className="max-desk:hidden" />
      </div>
    </div>
    <IssuesBanner />
    {data && <Guide compact={data.queue.total > 0} />}

    <Loaded resource={resource}>{({ queue, event }) => (
      <div className="grid items-start gap-4 desk:grid-cols-[minmax(250px,290px)_minmax(400px,1fr)_minmax(300px,380px)]">
        <aside aria-label="情报队列" className="card flex max-h-[420px] flex-col overflow-hidden desk:sticky desk:top-[72px] desk:max-h-[calc(100vh-88px)]">
          <div className="card-head"><h2 className="card-title">情报队列</h2><span className="muted">{term ? `${items.length} / ` : ''}{queue.total} 条</span></div>
          <div className="grid grid-cols-2 gap-2 border-b border-line p-3">
            <select aria-label="按状态筛选" value={filter} onChange={e => applyFilter({ nextFilter: e.target.value })}>
              <Options options={role === 'analyst' ? { ...filters, mine: '我的补检' } : filters} />
            </select>
            <select aria-label="按领域筛选" value={domain} onChange={e => applyFilter({ nextDomain: e.target.value })}>
              <Options options={{ all: '全部领域', ...domains }} />
            </select>
          </div>
          <div ref={listRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-subtle/60 p-2.5">
            {items.map(item => <QueueCard key={item.id} item={item} active={item.id === eventId} onSelect={id => {
              setDirectId(undefined)
              select(id)
              if (narrow()) detailRef.current?.scrollIntoView({ behavior: scrollBehavior() })
            }} />)}
            {!items.length && <p className="px-3 py-8 text-center text-[13px] text-ink-3">{term ? '当前页没有匹配的条目。' : event ? emptyText : '队列为空。'}</p>}
          </div>
          <Pager {...queue} onChange={nextPage => applyFilter({ nextPage })} />
        </aside>
        {event && event.id === eventId && (listed || event.id === directId)
          ? <Workspace key={event.id} item={event} outsideQueue={!listed} detailRef={detailRef} reviewRef={reviewRef} onReviewed={afterReview} onChanged={afterChange} />
          : <section className="card desk:col-span-2"><Empty action={items.length ? undefined : emptyAction} className="py-20">
            {items.length ? '请选择本页的情报查看详情。' : term ? '当前页没有匹配的条目。' : emptyText}
          </Empty></section>}
      </div>
    )}</Loaded>

    {help && <Modal title="键盘快捷键" onClose={() => setHelp(false)}>
      <dl className="divide-y divide-line">
        {shortcuts.map(([keys, label]) => <div key={label} className="flex items-center justify-between py-2.5">
          <dt className="text-ink-2">{label}</dt>
          <dd className="flex items-center gap-1">{keys.map((k, i) => <span key={k} className="flex gap-1">{i > 0 && <span className="text-ink-3">{k === '4' ? '–' : '/'}</span>}<kbd>{k}</kbd></span>)}</dd>
        </div>)}
      </dl>
      <div className="mt-3 flex justify-end"><Button onClick={() => setHelp(false)} data-autofocus>知道了</Button></div>
    </Modal>}
  </>
}

function Workspace({ item, outsideQueue, detailRef, reviewRef, onReviewed, onChanged }) {
  const { ws } = useWorkspace()
  const [focus, setFocus] = useState({ sourceId: undefined, locate: undefined, tick: 0 })
  const [sheet, setSheet] = useState(false)
  const sourceTrigger = useRef(null)
  function locate(sourceId, field, text, trigger) {
    setFocus(prev => ({ sourceId, locate: field ? { sourceId, field, text } : undefined, tick: prev.tick + 1 }))
    if (narrow() && !sheet) {
      sourceTrigger.current = trigger || document.activeElement
      setSheet(true)
    }
  }
  function closeSource() {
    setSheet(false)
    sourceTrigger.current?.focus({ preventScroll: true })
  }
  const mine = needsMySupplement(item, ws.actor)
  const supplement = <SupplementPanel item={item} onChanged={onChanged} onLocate={locate} />
  return <>
    <article ref={detailRef} className="card animate-fade-up scroll-mt-28">
      {outsideQueue && <p className="border-b border-line bg-subtle px-6 py-2.5 text-sm text-ink-2">从链接打开 · 此条目不在当前队列页</p>}
      <EventDetail item={item} focus={focus} onLocate={locate} onAsk={gap => reviewRef.current?.ask(gap)} />
    </article>
    <aside aria-label="原文与复核" className="flex min-w-0 flex-col gap-4 desk:sticky desk:top-[72px] desk:max-h-[calc(100vh-88px)] desk:overflow-y-auto desk:overscroll-contain desk:rounded-xl [&>*]:shrink-0">
      <SourcePanel item={item} focus={focus} onLocate={locate} sheet={sheet} onCloseSheet={closeSource} />
      {mine && supplement}
      <ReviewPanel key={item.version} ref={reviewRef} item={item} onReviewed={onReviewed} onChanged={onChanged} onLocate={locate} />
      {item.supplement && !mine && supplement}
    </aside>
  </>
}
