import { useCallback, useEffect, useRef, useState } from 'react'
import { post, request } from '../lib/api.js'
import { cx, formatDate, runStatuses, runTones, sourceKinds } from '../lib/format.js'
import { useSession, useWorkspace } from '../lib/workspace.jsx'
import { Badge, Button, Callout, Card, Disclosure, Drawer, Empty, External, Form, Icon, Input, PageHeader, Select, Submit, TextArea, useFeedback } from '../ui/index.jsx'
import { IssuesBanner, PathList } from '../ui/shared.jsx'
import McpSettings from './McpSettings.jsx'

const operations = {
  model: ['模型响应', 'cpu', 'bg-violet-50 text-violet-600 ring-violet-200'],
  search: ['检索文献', 'search', 'bg-accent-tint text-accent ring-accent-line'],
  article: ['读取论文', 'literature', 'bg-sky-50 text-sky-600 ring-sky-200'],
  trial: ['核对试验登记', 'registry', 'bg-indigo-50 text-indigo-600 ring-indigo-200'],
  candidate: ['提交候选', 'send', 'bg-ok-tint text-ok ring-ok-line'],
  meeting: ['查找会议披露', 'meeting', 'bg-amber-50 text-amber-600 ring-amber-200'],
  competitor: ['查找企业动态', 'company', 'bg-orange-50 text-orange-600 ring-orange-200']
}
const outcomes = { no_hits: '零命中', all_handled: '无新材料', source_failed: '来源失败', mapping: '映射失败', no_sections: '缺少段落',
  identity: '研究身份待核实', extraction: '抽取未通过校验', partial: '部分覆盖', budget: '额度用尽或中断', no_candidate: '无可送审候选', no_search: '未执行检索' }
const actionNames = { search: '文献检索', article: '论文读取', trial: '试验登记', meeting: '会议', competitor: '企业动态' }

const RunBadge = ({ run }) => <Badge dot pulse={run.status === 'running'} tone={runTones[run.status] || 'neutral'}>{outcomes[run.outcome] || runStatuses[run.status]}</Badge>

function taskHint(ws, card) {
  if (!card) return ''
  if (ws.agent.mode === 'replay') {
    return card.replayFrom ? `演练窗口 ${card.replayFrom} 至 ${card.replayThrough} 对应封存论文的发表时间，换到其他时段会零命中。`
      : '这张任务卡没有演练窗口，封存库中可能没有对应材料。'
  }
  const baseline = ws.baselined?.includes(card.study) ? '已有确认基线，本轮按增量比较。' : '尚无确认基线，首批结果将标为“建立基线”。'
  return `默认回看 ${card.lookbackDays} 天，${card.dateRule === 'published' ? '只按发表日纳入' : '发表日或收录日落在窗口内都纳入'}。系统会同时执行研究追踪和未解问题检索。${baseline}`
}

function useRuns(initialId, initialTaskCardId) {
  const { refresh, fail } = useWorkspace()
  const [state, setState] = useState({ runs: null, detail: null })
  const live = useRef({ ticket: 0, timer: 0, id: initialId, taskCardId: initialTaskCardId, running: false, alive: true })

  const load = useCallback(async (id = live.current.id, taskCardId = live.current.taskCardId) => {
    const ctl = live.current
    clearTimeout(ctl.timer)
    const ticket = ++ctl.ticket
    if (id !== ctl.id || taskCardId !== ctl.taskCardId) setState(prev => ({ ...prev, detail: null }))
    ctl.id = id
    ctl.taskCardId = taskCardId
    try {
      const [runs, detail] = await Promise.all([
        request('/api/agent/runs'),
        id ? request(`/api/agent/runs/${id}`)
          : taskCardId ? request(`/api/agent/runs/latest-literature?${new URLSearchParams({ taskCardId })}`) : null
      ])
      if (!ctl.alive || ticket !== ctl.ticket) return
      setState({ runs, detail })
      const running = detail?.status === 'running' || runs.some(run => run.status === 'running')
      if (ctl.running && !running) refresh().catch(() => {})
      ctl.running = running
      if (running) ctl.timer = setTimeout(() => load(), 900)
    } catch (error) {
      if (ctl.alive && ticket === ctl.ticket) { fail(error); setState(prev => ({ ...prev, runs: prev.runs || [] })) }
    }
  }, [refresh, fail])

  useEffect(() => {
    const ctl = live.current
    ctl.alive = true
    load()
    return () => { ctl.alive = false; clearTimeout(ctl.timer) }
  }, [load])
  return { ...state, load }
}

export default function Agent({ params }) {
  const { ws, allowed, study, taskOptions, windowFor, connectivity, checking, checkConnections, fail } = useWorkspace()
  const { agent } = ws
  const runner = allowed('admin', 'analyst')
  const active = ws.taskCards.filter(card => card.active)
  const [cardId, setCardId] = useSession('taskCardId', undefined)
  const wanted = cardId ?? agent.task.taskCardId ?? agent.task.study
  const initial = active.find(card => card.id === (params.taskCardId ?? wanted)) || active[0]
  const fill = card => ({ taskCardId: card?.id || agent.task.study, keywords: card?.keywords || '', ...windowFor(card) })
  const [form, setForm] = useState(() => fill(initial))
  const [mcp, setMcp] = useState(false)
  const { runs, detail, load } = useRuns(params.runId, initial?.id)
  const card = active.find(item => item.id === form.taskCardId)
  const bind = name => ({ name, value: form[name] || '', onChange: e => setForm({ ...form, [name]: e.target.value }) })
  useEffect(() => { if (params.taskCardId) setCardId(params.taskCardId) }, [])

  function showRunTask(run) {
    const { taskCardId = run.task.study, keywords, from, through } = run.task
    setCardId(taskCardId)
    setForm({ taskCardId, keywords, from, through })
  }

  useEffect(() => {
    if (params.runId && detail?.id === params.runId && detail.task) showRunTask(detail)
  }, [detail?.id, params.runId])

  const historicalTask = detail?.task && !card ? { [form.taskCardId]: study(detail.task.study).name } : {}

  return <>
    <PageHeader title="Agent 运行" description="选择任务卡后会带出检索词和建议观察窗。">
      <Badge icon="cpu" tone={agent.canRun ? 'accent' : 'warn'}>{agent.mode === 'live' ? '在线' : '离线材料 · 演练'} · {agent.canRun ? agent.model : '待配置模型'}</Badge>
      {agent.canConfigureMcp && <Button icon="plug" onClick={() => setMcp(true)}>配置 MCP 服务</Button>}
    </PageHeader>
    <IssuesBanner />
    <div className="grid items-start gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
      <div className="space-y-5">
        <Card title="启动检索" icon="play">
          <Form onSubmit={async body => { const run = await post('/api/agent/runs', { ...body, keywords: body.keywords || undefined }); await load(run.id) }}>
            <Select label="任务卡" name="taskCardId" required options={{ ...taskOptions, ...historicalTask }} value={form.taskCardId}
              onChange={e => {
                const selected = e.target.value
                setCardId(selected)
                setForm(fill(active.find(item => item.id === selected)))
                load(null, selected)
              }} />
            <Input label="检索词" maxLength={300} placeholder="留空使用任务卡检索词" {...bind('keywords')} />
            <div className="grid grid-cols-2 gap-2">
              <Input label="开始日期" type="date" required {...bind('from')} />
              <Input label="结束日期" type="date" required {...bind('through')} />
            </div>
            {card && <p className="rounded-lg bg-subtle px-3 py-2 text-[12.5px] text-ink-2">{taskHint(ws, card)}</p>}
            <Submit icon="play" className="w-full" disabled={!agent.canRun || !runner || !card || Boolean(params.runId && !runs)} autoFocus={Boolean(params.taskCardId)}>启动检索与分析</Submit>
            <p className="muted">{runner ? '候选生成后，由医学复核人登录提交决定。' : '检索由 BD 人员或管理员启动。'}</p>
          </Form>
        </Card>

        <Card title="数据来源连接" icon="plug" extra={runner && <Button size="sm" variant="ghost" icon="refresh" disabled={checking}
          onClick={() => checkConnections().catch(fail)}>{checking ? '检查中…' : '检查连接'}</Button>}>
          {agent.connections.map(connection => {
            const check = connectivity.find(item => item.id === connection.id)
            return (
              <div key={connection.id} className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div><div className="font-medium">{connection.label}</div>
                    <div className="muted">{connection.actions.map(action => actionNames[action] || action).join(' · ')}</div></div>
                  <Badge dot tone={!check ? 'neutral' : check.ready ? 'ok' : 'warn'}>{!check ? '待检查' : check.ready ? '工具已发现' : '配置待核实'}</Badge>
                </div>
                {(check?.error || check?.missing?.length > 0) && <p className="form-error">{check.error || check.missing.join('、')}</p>}
              </div>
            )
          })}
          <p className="muted">{agent.mode === 'replay' ? '服务提供封存的公开论文和登记摘录。演练记录会标注来源模式。'
            : 'PubMed 与 ClinicalTrials.gov 无需供应商凭据。供应商 MCP 可作为补充通道接入。'}</p>
        </Card>

        <Card title="历史运行" icon="clock" flush extra={runs?.length ? `${runs.length} 次` : null} className="overflow-hidden">
          <div className="max-h-[420px] divide-y divide-line overflow-y-auto">
            {!runs && <div className="space-y-2 p-4"><div className="skeleton h-10" /><div className="skeleton h-10" /></div>}
            {runs?.length === 0 && <p className="muted p-4">暂无运行记录。</p>}
            {runs?.map(run => (
              <button key={run.id} type="button" className="row-item" aria-pressed={detail?.id === run.id}
                onClick={() => { if (run.task) showRunTask(run); load(run.id) }}>
                <span className="flex items-center justify-between gap-2">
                  <strong className="truncate font-medium">{study(run.task?.study).name} · {run.sourceKind ? sourceKinds[run.sourceKind] : '文献'}</strong>
                  <RunBadge run={run} />
                </span>
                <span className="muted mt-0.5 block">{formatDate(run.createdAt)} · {run.mode === 'live' ? '在线' : '离线演练'}{run.trigger === 'scheduled' ? ' · 定时' : run.trigger === 'supplement' ? ' · 补检' : ''}</span>
              </button>
            ))}
          </div>
        </Card>
      </div>

      {detail ? <RunDetail key={detail.id} run={detail} load={load} />
        : <Card title="运行明细" icon="timeline">{runs ? <Empty icon="spark" className="py-16">当前没有选中的运行明细。可启动本任务的文献检索，或从历史记录打开一次运行。</Empty>
          : [0, 1, 2].map(i => <div key={i} className="skeleton h-16" />)}</Card>}
    </div>
    {mcp && <Drawer wide title="配置 MCP 服务" description="接入供应商 MCP，作为公开主通道的补充。" onClose={() => setMcp(false)}><McpSettings /></Drawer>}
  </>
}

function RunDetail({ run, load }) {
  const { study, allowed, openEvent } = useWorkspace()
  const ids = run.eventIds || (run.eventId ? [run.eventId] : [])
  const running = run.status === 'running'
  const tokens = run.calls.reduce((sum, call) => sum + (call.usage?.totalTokens || 0), 0)
  const elapsed = run.calls.reduce((sum, call) => sum + (call.durationMs || 0), 0)
  const meta = [run.sourceKind ? sourceKinds[run.sourceKind] : run.trigger === 'focused' ? '单篇分析' : '文献',
    run.mode === 'live' ? '在线' : '离线演练', run.task?.from && `${run.task.from} 至 ${run.task.through}`,
    { complete: '完整覆盖', partial: '部分覆盖', failed: '覆盖失败' }[run.coverage]].filter(Boolean)
  return (
    <Card id="run-detail" title={`运行明细 · ${study(run.task?.study).name}`} icon="timeline" extra={<RunBadge run={run} />} bodyClass="gap-4! p-5!" className="animate-fade-up">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-3">
        <span>{meta.join(' · ')}</span>
        <span className="ml-auto">{run.calls.length} 步{elapsed > 0 && ` · ${duration(elapsed)}`}{tokens > 0 && ` · ${tokens.toLocaleString()} tokens`}</span>
      </div>
      {run.note && <Callout tone={run.status === 'failed' ? 'danger' : run.status === 'needs_evidence' ? 'warn' : 'neutral'}>{run.note}</Callout>}
      {run.modelNote && <p className="text-ink-2"><span className="font-medium text-ink">模型说明：</span>{run.modelNote}</p>}
      {run.errorDetail && <p className="form-error">{run.errorDetail}</p>}
      {ids.length > 0 && <div className="flex flex-wrap items-center gap-2">
        {ids.map((id, i) => <Button key={id} variant="primary" iconRight="right" onClick={() => openEvent(id)}>打开待审事件{ids.length > 1 ? ` ${i + 1}` : ''}</Button>)}
        {run.status === 'ready' && !allowed('reviewer') && <span className="muted ml-1">下一步：请医学复核人登录，在待审工作台提交决定。</span>}
      </div>}
      <PendingHits run={run} load={load} />
      <div>
        <h3 className="section-title mb-4">执行步骤</h3>
        <ol className="relative">
          {run.calls.map((call, i) => <Step key={i} call={call} last={i === run.calls.length - 1 && !running} running={running} />)}
          {running && <li className="relative flex gap-3" role="status">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-tint ring-1 ring-accent-line"><i className="size-2.5 animate-breathe rounded-full bg-accent" /></span>
            <div className="flex-1 space-y-2 pt-1.5"><span className="text-[13px] text-accent">{run.calls.length ? '正在执行下一步…' : '等待执行首个工具动作。'}</span>
              <div className="skeleton h-3 w-2/3" /><div className="skeleton h-3 w-1/3" /></div>
          </li>}
        </ol>
        {!run.calls.length && !running && <p className="muted">本次运行没有记录工具动作。</p>}
      </div>
    </Card>
  )
}

const duration = ms => ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`

function Step({ call, last, running }) {
  const [label, icon, color] = operations[call.operation] || [call.operation, 'info', 'bg-sunken text-ink-2 ring-line']
  const result = call.result
  const data = result?.data
  const ok = call.operation === 'model' || result?.state === 'ok'
  const reference = data?.pmid || data?.nct
  const via = [call.args?.query, result?.provider, result?.tool].filter(Boolean).join(' · ')
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!last && <span aria-hidden="true" className="absolute top-9 bottom-1 left-4 w-px bg-line-strong" />}
      <span className={cx('grid size-8 shrink-0 place-items-center rounded-full ring-1', color)}><Icon name={icon} size={15} /></span>
      <div className="min-w-0 flex-1 space-y-1.5 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="font-medium">{label}</strong>
          <span className={cx('inline-flex items-center gap-1 text-[12px]', ok ? 'text-ok' : 'text-warn')}>
            <Icon name={ok ? 'check' : 'alert'} size={12} strokeWidth={2.4} />{ok ? '完成' : result ? '待核' : running ? '处理中' : '处理中或中断'}
          </span>
          {reference && <span className="font-mono text-[12px] text-ink-3">{reference}</span>}
          <span className="ml-auto flex gap-1.5">
            {call.durationMs != null && <Badge icon="clock">{duration(call.durationMs)}</Badge>}
            {call.usage && <Badge tone="violet">{call.usage.totalTokens} tokens</Badge>}
          </span>
        </div>
        {data?.records && <p className="text-[13px] text-ink-2">{data.records.length} 条命中 · {data.truncated ? `已截断，来源共 ${data.total ?? '未知'} 条` : data.complete ? '返回完整' : '返回部分结果'}</p>}
        {via && <p className="muted break-words">{via}</p>}
        {result?.fallbackFrom && <Callout tone="warn" icon="undo" className="py-2!">{result.fallbackFrom.provider} 失败，已改用公开主通道。</Callout>}
        {data?.materialScope && <p className="muted">材料范围：{data.materialScope}</p>}
        <PathList paths={data?.paths} />
        {result?.error && <p className="form-error">{result.error}</p>}
      </div>
    </li>
  )
}

function PendingHits({ run, load }) {
  const { allowed, notify, fail } = useWorkspace()
  const { prompt } = useFeedback()
  const [busy, setBusy] = useState(null)
  const [identity, setIdentity] = useState(null)
  const unverified = run.unverified || []
  const others = (run.unprocessed || []).filter(row => !unverified.some(item => item.pmid === row.pmid))
  const broad = run.broadHits || []
  const runner = allowed('admin', 'analyst')

  async function act(kind, pmid) {
    const body = { pmid: String(pmid) }
    if (kind === 'dismiss') {
      body.note = await prompt('排除该命中', { label: '排除理由', action: '排除', danger: true })
      if (!body.note?.trim()) return
    }
    setBusy(pmid)
    try {
      const result = await post(`/api/agent/runs/${run.id}/${kind}`, body)
      await load(result.runId || run.id)
      notify(result.runId ? '已开始单独分析这篇论文' : '已排除该命中')
    } catch (error) { fail(error) } finally { setBusy(null) }
  }

  const row = (hit, actions, note) => (
    <li key={hit.pmid} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
      <div className="min-w-56 flex-1">
        <External href={`https://pubmed.ncbi.nlm.nih.gov/${hit.pmid}/`} className="text-[13.5px] font-medium">{hit.title}</External>
        <div className="muted">PMID {hit.pmid} · {hit.date}{hit.paths && ` · ${hit.paths.join('、')}`}{hit.read && ' · 已读'}</div>
        {note && <div className="muted">{note}</div>}
      </div>
      <div className="flex gap-1.5">{actions}{runner && <Button size="sm" variant="ghost" disabled={busy === hit.pmid} onClick={() => act('dismiss', hit.pmid)}>排除</Button>}</div>
    </li>
  )
  const hitRow = hit => row(hit, runner && <Button size="sm" icon="play" disabled={busy === hit.pmid} onClick={() => act('focus', hit.pmid)}>单独分析</Button>)
  const list = children => <ul className="divide-y divide-line">{children}</ul>

  return <>
    {unverified.length > 0 && <Disclosure title="补查研究身份" icon="alert" count={unverified.length} defaultOpen className="border-warn-line!">
      <p className="text-[13px] text-ink-2">以下论文的摘要中没有 {run.task.study}。请核对全文或 <External href={`https://clinicaltrials.gov/study/${run.task.study}`}>登记页出版物列表</External>。</p>
      {list(unverified.map(hit => allowed('reviewer')
        ? row(hit, <Button size="sm" icon="check" onClick={() => setIdentity(hit)}>确认属于本研究</Button>)
        : row(hit, null, '需由医学复核人确认研究身份。')))}
    </Disclosure>}
    {others.length > 0 && <Disclosure title="未送审的命中" icon="inbox" count={others.length} defaultOpen={run.status !== 'ready'}>{list(others.map(hitRow))}</Disclosure>}
    {broad.length > 0 && <Disclosure title="同类研究线索" icon="layers" count={broad.length}>
      <p className="muted">仅由人群与干预或同义词检索命中，可能属于其他研究，不影响本研究的覆盖判断。</p>{list(broad.map(hitRow))}
    </Disclosure>}
    {identity && <Drawer title="确认属于本研究" description={identity.title} onClose={() => setIdentity(null)}>
      <Form submit="确认并重新分析" onSubmit={async body => {
        const result = await post(`/api/agent/runs/${run.id}/identity`, { ...body, pmid: String(identity.pmid) })
        setIdentity(null); await load(result.runId); notify('研究身份已确认，正在重新分析')
      }}>
        <Input label="依据链接" type="url" name="url" required defaultValue={`https://pubmed.ncbi.nlm.nih.gov/${identity.pmid}/`} />
        <Input label="依据位置" name="location" required maxLength={240} placeholder="例如正文 Methods 首段" data-autofocus />
        <TextArea label="确认理由" name="note" rows={3} required maxLength={1200} />
      </Form>
    </Drawer>}
  </>
}
