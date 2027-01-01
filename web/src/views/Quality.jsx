import { useEffect, useRef, useState } from 'react'
import { downloadBlob, post, readDetail, remove, request } from '../lib/api.js'
import { correctionStatus, formatDate, materialFields, roleLabels, runStatuses, weekWindow } from '../lib/format.js'
import { useData, useSession, useWorkspace } from '../lib/workspace.jsx'
import { Badge, Button, Callout, Card, Check, Drawer, Empty, External, Form, Input, LinkButton, MaterialFields, Options, PageHeader,
  Pager, Select, Stat, Submit, TextArea, useFeedback } from '../ui/index.jsx'
import { BarChart, CompareBars, Gauge, StackedBar, palette } from '../ui/charts.jsx'
import { Loaded } from '../ui/shared.jsx'

const steps = { import: ['导入', palette.sky], review: ['复核', palette.blue], supplement: ['补检', palette.amber], publish: ['签发', palette.teal] }
const runColors = { running: palette.blue, ready: palette.teal, observed: palette.slate, needs_evidence: palette.amber, failed: palette.rose }
const correctionTone = target => target.replacementBriefId ? 'ok' : target.decision === 'affected' ? 'danger' : target.decision === 'unaffected' ? 'neutral' : 'warn'

export default function Quality({ params }) {
  const { ws, refresh, notify } = useWorkspace()
  const [query, setQuery] = useSession('metricsQuery', weekWindow())
  const [pilotDomain, setPilotDomain] = useSession('pilotDomain', '')
  const [page, setPage] = useSession('qualityPage', 1)
  const [registering, setRegistering] = useState(Boolean(params.correctionSourceId))
  const wanted = useRef(params.correctionId)
  const jump = useRef(Boolean(params.correctionId))

  const metrics = useData(() => request(`/api/metrics/pilot?${new URLSearchParams(query)}`), [query])
  const pilot = useData(() => request(`/api/pilot${pilotDomain ? `?domain=${encodeURIComponent(pilotDomain)}` : ''}`), [pilotDomain])
  const corrections = useData(async () => {
    const [list, archive] = await Promise.all([request(`/api/corrections?page=${page}`),
      ws.actor?.role === 'analyst' ? request('/api/briefs?limit=20') : { items: [] }])
    const [detail, ...briefs] = await Promise.all([readDetail('corrections', wanted.current || list.items[0]?.id),
      ...archive.items.map(item => readDetail('briefs', item.id))])
    const sources = Object.assign({}, ...briefs.map(brief => brief?.sources))
    if (params.correctionSourceId) sources[params.correctionSourceId] = params.correctionSource
    return { list, detail, sources }
  }, [page])

  const detailId = corrections.data?.detail?.id
  useEffect(() => {
    if (!jump.current || !detailId) return
    jump.current = false
    const node = document.getElementById('correction-detail')
    node?.focus({ preventScroll: true })
    node?.scrollIntoView({ block: 'start' })
  }, [detailId])

  function open(id) {
    wanted.current = id
    jump.current = true
    if (id === detailId) { jump.current = false; document.getElementById('correction-detail')?.scrollIntoView({ block: 'start' }) }
    else corrections.reload()
  }
  const reloadCorrections = () => Promise.all([refresh(), corrections.reload(), metrics.reload()])
  const targets = Object.fromEntries(Object.entries(corrections.data?.sources || {}).map(([id, source]) =>
    [id, `${source.identifier || source.type} · ${source.title} · ${source.location}`]))
  const canRegister = ws.actor?.role === 'analyst' && Object.keys(targets).length > 0
  const reasons = Object.entries(ws.feedbackReasons).map(([code, label]) => ({ label, value: ws.feedback[code] || 0 })).sort((a, b) => b.value - a.value)

  return <>
    <PageHeader title="复核质量与更正" description="跟踪复核人时、退回原因、勘误处理和试点评估。">
      {canRegister && <Button variant="primary" icon="plus" onClick={() => setRegistering(true)}>登记勘误</Button>}
    </PageHeader>
    <Loaded resource={metrics}>{data => <div className="space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-5">
          <MetricsPanel metrics={data} query={query} onQuery={setQuery} onOpen={open} />
          <Loaded resource={corrections}>{({ detail }) => detail
            ? <CorrectionDetail key={detail.id} correction={detail} onDone={reloadCorrections} />
            : <Card title="勘误追踪" icon="alert"><Empty icon="checkCircle">由 BD 人员在原文依据处登记勘误。登记后可在这里查看受影响的在途事件和签发条目。</Empty></Card>}</Loaded>
        </div>
        <aside className="space-y-5">
          <Card title="累计复核原因" icon="chart" extra={`${reasons.reduce((sum, row) => sum + row.value, 0)} 次`}><BarChart rows={reasons} color={palette.violet} /></Card>
          {corrections.data?.list.items.length > 0 && <Card title="勘误记录" icon="alert" flush className="overflow-hidden">
            <div className="divide-y divide-line">{corrections.data.list.items.map(item => (
              <button key={item.id} type="button" className="row-item" aria-pressed={item.id === detailId} onClick={() => open(item.id)}>
                <strong className="block font-medium">{item.title}</strong>
                <span className="muted">{formatDate(item.at)} · {item.targetCount} 条待核对或已处理</span>
              </button>
            ))}</div>
            <Pager {...corrections.data.list} onChange={next => { wanted.current = undefined; setPage(next) }} />
          </Card>}
        </aside>
      </div>
      <Loaded resource={pilot}>{data => <Evaluation pilot={data} domain={pilotDomain} onDomain={setPilotDomain}
        onDone={() => Promise.all([refresh(), pilot.reload()])} />}</Loaded>
    </div>}</Loaded>

    {registering && canRegister && <Drawer title="登记勘误" onClose={() => setRegistering(false)}>
      <Form submit="登记勘误" onSubmit={async (body, fields) => {
        const result = await post('/api/corrections', { sourceId: body.sourceId, note: body.note, material: materialFields(fields) })
        wanted.current = result.id
        jump.current = true
        setRegistering(false)
        if (page !== 1) { setPage(1); await refresh() } else await reloadCorrections()
        notify(`已登记勘误，${result.targets} 条签发记录待核对，${result.inFlight} 条在途事件已标记`)
      }}>
        <Select label="已引用的原出处" name="sourceId" required defaultValue={params.correctionSourceId || ''} options={{ '': '请选择原出处', ...targets }} />
        <TextArea label="勘误说明" name="note" maxLength={1500} rows={3} required data-autofocus={params.correctionSourceId ? true : undefined} />
        <MaterialFields />
      </Form>
    </Drawer>}
  </>
}

function MetricsPanel({ metrics, query, onQuery, onOpen }) {
  const { ws, domains } = useWorkspace()
  const byStep = {}
  for (const row of metrics.work) byStep[row.step] = (byStep[row.step] || 0) + row.minutes
  const reasons = Object.entries(metrics.rework).filter(([, count]) => count)
    .map(([code, value]) => ({ label: ws.feedbackReasons[code] || code, value })).sort((a, b) => b.value - a.value)

  async function submit(body, _, format) {
    if (body.excludeReplay) body.excludeReplay = '1'
    else delete body.excludeReplay
    const search = new URLSearchParams(body)
    const name = `pilot-${body.from}-${body.through}`
    if (format === 'csv') {
      const response = await fetch(`/api/metrics/pilot.csv?${search}`)
      if (!response.ok) throw new Error((await response.json()).error)
      return downloadBlob(await response.blob(), `${name}.csv`)
    }
    const result = await request(`/api/metrics/pilot?${search}`)
    if (format === 'json') return downloadBlob(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }), `${name}.json`)
    onQuery(body)
  }

  return <>
    <Card title="本期质量与人时" icon="gauge" extra={`${metrics.from} 至 ${metrics.through}`} flush>
      <div className="border-b border-line bg-subtle/60 p-4">
        <Form key={JSON.stringify(query)} onSubmit={submit}>
          <div className="flex flex-wrap items-end gap-3">
            <Input className="w-40" label="起始日期" name="from" type="date" required defaultValue={query.from} />
            <Input className="w-40" label="结束日期" name="through" type="date" required defaultValue={query.through} />
            <Select className="w-36" label="领域" name="domain" defaultValue={query.domain || ''} options={{ '': '全部领域', ...domains }} />
            <Check className="h-9" label="排除演练记录" name="excludeReplay" value="1" defaultChecked={Boolean(query.excludeReplay)} />
            <div className="ml-auto flex gap-2">
              <Submit value="view">更新</Submit>
              <Submit variant="secondary" icon="download" value="csv">CSV</Submit>
              <Submit variant="secondary" icon="download" value="json">JSON</Submit>
            </div>
          </div>
        </Form>
      </div>
      <div className="space-y-6 p-5">
        {!metrics.eventCount && query.excludeReplay && ws.agent?.mode === 'replay' && <Callout tone="accent">
          演练记录已排除。取消勾选“排除演练记录”可查看演练数据。{' '}
          <LinkButton onClick={() => { const { excludeReplay, ...rest } = query; onQuery(rest) }}>显示演练数据</LinkButton></Callout>}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          <Stat label="新事件" value={metrics.eventCount} />
          <Stat label="Agent 首先提示" value={metrics.proactiveCount} tone="accent" />
          <Stat label="人工先发现" value={metrics.humanFirstCount} />
          <Stat label="记录人时" value={<>{Math.round(metrics.totalMinutes)}<span className="ml-1 text-sm font-normal text-ink-3">分钟</span></>} />
          <Stat label="待更正" value={metrics.openCorrections.length} tone={metrics.openCorrections.length ? 'danger' : 'neutral'} />
        </dl>
        <section>
          <h3 className="section-title mb-3">人时分布</h3>
          <StackedBar label="人时分布" unit=" 分钟" empty="本期没有记录耗时。"
            segments={Object.entries(byStep).map(([step, value]) => ({ label: steps[step]?.[0] || step, value, color: steps[step]?.[1] || palette.slate }))} />
          {metrics.work.length > 0 && <p className="muted mt-2">{metrics.work.map(row => `${steps[row.step]?.[0] || row.step}（${roleLabels[row.role] || row.role}）${Math.round(row.minutes * 10) / 10} 分钟`).join(' · ')}</p>}
        </section>
        <div className="grid gap-8 md:grid-cols-2">
          <section><h3 className="section-title mb-3">退回与修订原因</h3><BarChart rows={reasons} color={palette.amber} empty="本期没有。" /></section>
          <section><h3 className="section-title mb-3">运行状态</h3>
            <StackedBar label="运行状态分布" unit=" 次" empty="本期没有运行。" segments={metrics.runs.map(run => ({
              label: `${run.mode === 'replay' ? '演练' : '在线'}${runStatuses[run.status] || run.status}`, value: run.count, color: runColors[run.status] || palette.slate }))} /></section>
        </div>
        {metrics.openCorrections.length > 0 && <section className="space-y-2"><h3 className="section-title">待更正</h3>
          {metrics.openCorrections.map((row, i) => <div key={i} className="flex flex-wrap items-center gap-2">
            <LinkButton arrow={false} onClick={() => onOpen(row.correctionId)}>{row.title}</LinkButton>
            <span className="muted">简报 #{row.briefId}</span><Badge tone={correctionTone(row)}>{correctionStatus(row)}</Badge></div>)}
        </section>}
      </div>
    </Card>
  </>
}

function CorrectionDetail({ correction, onDone }) {
  const { ws, go, openEvent, notify } = useWorkspace()
  const { source, material } = correction
  return (
    <Card id="correction-detail" tabIndex={-1} title={material.title} icon="alert" className="scroll-mt-20" extra={`${correction.reportedBy} · ${formatDate(correction.at)}`} bodyClass="gap-4! p-5!">
      <p>{correction.note}</p>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg bg-subtle p-3.5 text-[13px]"><h3 className="mb-1 font-semibold text-ink-3">原出处</h3><p>{source?.title || correction.sourceId} · {source?.location}</p></div>
        <div className="space-y-1 rounded-lg border border-accent-line bg-accent-tint/50 p-3.5 text-[13px]">
          <h3 className="font-semibold text-accent">勘误依据</h3>
          <p className="muted">{material.identifier} · {material.version} · {material.location}</p>
          <p className="whitespace-pre-line">{material.text}</p>
          <External href={material.url}>打开勘误原文</External>
        </div>
      </div>
      {correction.inFlight?.length > 0 && <section className="space-y-1.5"><h3 className="section-title">在途事件</h3>
        <div className="flex flex-wrap gap-4">{correction.inFlight.map((id, i) => <LinkButton key={id} onClick={() => openEvent(id)}>查看受影响事件{correction.inFlight.length > 1 && ` ${i + 1}`}</LinkButton>)}</div></section>}
      <section className="space-y-3"><h3 className="section-title">引用原出处的签发条目</h3>
        {!correction.targets.length && <p className="muted">没有引用原出处的签发条目。</p>}
        {correction.targets.map(target => (
          <div key={target.eventId} className="space-y-2 rounded-lg border border-line p-4">
            <div className="flex flex-wrap items-center gap-2"><strong className="font-medium">{target.title}</strong><Badge dot tone={correctionTone(target)}>{correctionStatus(target)}</Badge></div>
            <div className="flex flex-wrap gap-4">
              <LinkButton onClick={() => go('briefs', { briefId: target.briefId })}>原简报 #{target.briefId}</LinkButton>
              {target.replacementBriefId ? <LinkButton onClick={() => go('briefs', { briefId: target.replacementBriefId })}>更正简报 #{target.replacementBriefId}</LinkButton>
                : target.replacementId && <LinkButton onClick={() => openEvent(target.replacementId)}>查看更正条目</LinkButton>}
            </div>
            {target.review && <p className="text-[13px] text-ink-2">{target.review.reviewer} · {formatDate(target.review.at)} · {target.review.reason}</p>}
            {!target.decision && ws.actor?.role === 'reviewer' && <Form submit="保存影响判断" className="border-t border-line pt-3" onSubmit={async body => {
              const result = await post(`/api/corrections/${correction.id}/events/${target.eventId}`, body)
              await onDone(); notify(result.replacementId ? '已确认受影响，更正条目已进入待审' : '已记录影响判断')
            }}>
              <Select label="影响判断" name="decision" required options={{ '': '选择影响判断', affected: '影响既有结论', unaffected: '不影响既有结论' }} />
              <TextArea label="判定理由" name="reason" maxLength={1500} required />
            </Form>}
          </div>
        ))}
      </section>
    </Card>
  )
}

const pilotForms = { week: '登记配对周', event: '登记重要事件', miss: '登记漏检复盘' }
const pilotChecks = { event: ['controlReported', 'assistedReported', 'agentFirst'], miss: ['critical'] }

function Evaluation({ pilot: { weeks, events, misses, summary, stages }, domain, onDomain, onDone }) {
  const { allowed, domains, notify, fail } = useWorkspace()
  const { confirm } = useFeedback()
  const [kind, setKind] = useState(null)
  const serious = summary.criticalMisses + summary.factErrors + summary.unsupportedCitations
  const canDelete = allowed('admin', 'signer')
  const yes = value => value ? '是' : '否'
  const recall = row => row.total ? `${row.count}/${row.total} 项事件按时准确报告` : '尚未登记重要事件'

  async function drop(id) {
    if (!await confirm('删除这条试点评估记录？', { title: '删除记录', action: '删除', danger: true })) return
    try { await remove(`/api/pilot/${id}`); await onDone(); notify('记录已删除') } catch (error) { fail(error) }
  }
  const table = (title, head, rows, cells) => rows.length > 0 && <section>
    <h3 className="section-title mb-2">{title}</h3>
    <div className="overflow-x-auto rounded-lg border border-line"><table className="table">
      <thead><tr>{head.map(cell => <th key={cell}>{cell}</th>)}{canDelete && <th><span className="sr-only">操作</span></th>}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>{cells(row).map((cell, i) => <td key={i}>{cell}</td>)}
        {canDelete && <td className="py-1.5! text-right"><Button size="sm" variant="ghost" icon="trash" aria-label="删除" title="删除" onClick={() => drop(row.id)} /></td>}</tr>)}</tbody>
    </table></div>
  </section>
  const amount = (name, label) => <Input label={label} type="number" name={name} min="0" step="any" defaultValue="0" />

  return (
    <Card title="试点评估" icon="flask" bodyClass="gap-5! p-5!" extra={<>
      <select aria-label="按领域筛选试点评估" className="w-36!" value={domain} onChange={e => onDomain(e.target.value)}><Options options={{ '': '全部领域', ...domains }} /></select>
      <Button icon="download" href={`/api/pilot.csv${domain ? `?domain=${encodeURIComponent(domain)}` : ''}`} download>导出评估表</Button>
    </>}>
      <div className="flex flex-wrap gap-2">{Object.entries(pilotForms).map(([id, label]) => <Button key={id} size="sm" icon="plus" onClick={() => setKind(id)}>{label}</Button>)}</div>
      {serious > 0 && <Callout tone="danger">已记录关键漏报、重大事实错误或无支持引用。请先完成复盘，再决定是否扩大试点。</Callout>}
      {weeks.length + events.length + misses.length > 0 ? <>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="grid items-center gap-6 rounded-xl border border-line p-5 sm:grid-cols-[auto_1fr]">
            <Gauge value={weeks.length ? summary.savedRate : null} label="试点节省率" detail={weeks.length ? `净节省 ${summary.savedMinutes} 分钟` : '尚未登记配对周'} />
            <CompareBars unit=" 分钟" rows={[{ label: '常规组', value: summary.controlMinutes, color: palette.slate }, { label: '辅助组', value: summary.assistedMinutes, color: palette.teal }]} />
          </div>
          <div className="grid grid-cols-2 items-center gap-4 rounded-xl border border-line p-5">
            <Gauge value={summary.assistedRecall.rate} label="辅助组召回率" detail={recall(summary.assistedRecall)} color={palette.blue} />
            <Gauge value={summary.controlRecall.rate} label="常规组召回率" detail={recall(summary.controlRecall)} color={palette.slate} />
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat label="主动补获" value={summary.proactiveCatch} tone="accent" />
          <Stat label="关键漏报" value={summary.criticalMisses} tone={summary.criticalMisses ? 'danger' : 'neutral'} />
          <Stat label="重大事实错误" value={summary.factErrors} tone={summary.factErrors ? 'danger' : 'neutral'} />
          <Stat label="无支持引用" value={summary.unsupportedCitations} tone={summary.unsupportedCitations ? 'danger' : 'neutral'} />
          <Stat label="发现 / 抽取失败" value={`${summary.discoveryFailures} / ${summary.extractionFailures}`} />
        </dl>
      </> : <Empty icon="chart">按配对周登记实测数据。这里只统计人工登记的试点结果。</Empty>}
      {table('配对周', ['周', '领域', '常规组分钟', '辅助组分钟', '关键漏报', '事实错误', '无支持引用', '说明'], weeks,
        row => [row.week, row.domain, row.controlMinutes, row.assistedMinutes, row.criticalMisses, row.factErrors, row.unsupportedCitations, row.note])}
      {table('重要事件', ['周', '领域', '事件', '常规组按时准确', '辅助组按时准确', 'Agent 首先提示'], events,
        row => [row.week, row.domain, row.title, yes(row.controlReported), yes(row.assistedReported), yes(row.agentFirst)])}
      {table('漏检复盘', ['周', '领域', '材料', '失败类型', '最早偏差环节', '关键', '复盘'], misses,
        row => [row.week, row.domain, row.title, row.failure === 'discovery' ? '发现失败' : '抽取失败', stages[row.stage], yes(row.critical), row.note])}

      {kind && <Drawer title={pilotForms[kind]} onClose={() => setKind(null)}>
        <Form submit="保存" onSubmit={async (body, fields) => {
          for (const name of pilotChecks[kind] || []) body[name] = fields.has(name)
          await post('/api/pilot', { ...body, kind })
          await onDone(); setKind(null); notify('试点评估记录已保存')
        }}>
          <div className="grid-2">
            <Input label="周编号" name="week" required maxLength={40} defaultValue={weekWindow().from} />
            <Select label="领域" name="domain" required options={domains} defaultValue={domain || Object.keys(domains)[0]} />
          </div>
          {kind === 'week' && <>
            <div className="grid-2">{amount('controlMinutes', '常规组分钟')}{amount('assistedMinutes', '辅助组分钟')}
              {amount('factErrors', '重大事实错误数')}{amount('unsupportedCitations', '无支持引用数')}</div>
            {amount('criticalMisses', '关键漏报数（已单独复盘的不重复计）')}
            <TextArea label="说明" name="note" maxLength={1200} />
          </>}
          {kind === 'event' && <>
            <Input label="事件" name="title" required maxLength={500} />
            <Check label="常规组按时准确报告" name="controlReported" /><Check label="辅助组按时准确报告" name="assistedReported" /><Check label="Agent 首先提示" name="agentFirst" />
          </>}
          {kind === 'miss' && <>
            <Input label="漏检材料" name="title" required maxLength={500} />
            <div className="grid-2">
              <Select label="失败类型" name="failure" options={{ discovery: '发现失败', extraction: '抽取失败' }} />
              <Select label="最早偏差环节" name="stage" options={stages} defaultValue="search" />
            </div>
            <Check label="属于关键漏报" name="critical" />
            <TextArea label="复盘说明" name="note" rows={3} maxLength={1200} />
          </>}
        </Form>
      </Drawer>}
    </Card>
  )
}
