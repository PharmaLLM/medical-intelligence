import { useState } from 'react'
import { patch, post, request } from '../lib/api.js'
import { cx, formatDate, kindIcons, sourceKinds } from '../lib/format.js'
import { useData, useSession, useWorkspace } from '../lib/workspace.jsx'
import { Badge, Button, Callout, Card, Check, CoverageBadge, Disclosure, Drawer, Empty, Stepper, External, Form, Icon, Input, LinkButton, MinutesField,
  PageHeader, Select, Stat, Submit, Tabs, TextArea } from '../ui/index.jsx'
import { StatusDots, palette } from '../ui/charts.jsx'
import { IssuesBanner, Loaded, PathList } from '../ui/shared.jsx'

const weekdays = [['1', '周一'], ['2', '周二'], ['3', '周三'], ['4', '周四'], ['5', '周五'], ['6', '周六'], ['0', '周日']]
const recent = { complete: ['完整', palette.teal], partial: ['部分', palette.amber], failed: ['失败', palette.rose], running: ['运行中', palette.blue] }
const completenessHints = {
  index: '只登记标题和链接。条目进入“正文待获取”，覆盖显示为仅索引，本期不会被判为无变化。',
  excerpt: '填写可核对的摘录，条目直接进入待审。',
  fulltext: '填写全文中的具体位置（页码、表号或段落）和对应原文，条目直接进入待审。'
}

export default function Monitor() {
  const { ws, allowed, refresh, notify, fail, study, go } = useWorkspace()
  const [tab, setTab] = useSession('monitorTab', 'coverage')
  const [drawer, setDrawer] = useState(null)
  const [trials, setTrials] = useState({})
  const configurable = allowed('admin', 'analyst')
  const resource = useData(async () => {
    const [schedules, coverage] = await Promise.all([ws.agent ? request('/api/monitor/schedules') : [], request('/api/coverage')])
    return { schedules, coverage }
  }, [])
  const reload = () => Promise.all([refresh(), resource.reload()])
  const close = () => setDrawer(null)

  async function toggle(schedule) {
    try {
      await patch(`/api/monitor/schedules/${schedule.id}`, { enabled: !schedule.enabled })
      await resource.reload()
      notify(schedule.enabled ? '排程已暂停' : '排程已恢复')
    } catch (error) { fail(error) }
  }

  return <>
    <PageHeader title="监测与来源" description="先看今天查了什么、覆盖到哪一天，再安排采集或导入。">
      <Button icon="refresh" variant="ghost" onClick={reload} disabled={resource.loading}>刷新</Button>
      {configurable && ws.agent && <Button icon="calendar" onClick={() => setDrawer({ type: 'schedule' })}>安排采集</Button>}
      {configurable && <Button variant="primary" icon="upload" onClick={() => setDrawer({ type: 'import' })}>导入材料</Button>}
    </PageHeader>
    <IssuesBanner />
    <Loaded resource={resource}>{({ schedules, coverage }) => {
      const cards = coverage?.cards || []
      const rows = cards.flatMap(card => card.sources)
      const healthy = rows.filter(row => ['完整', '零命中'].includes(row.status)).length
      const gaps = rows.filter(row => (row.automatic || row.lastRunId) && !['完整', '零命中', '运行中'].includes(row.status)).length
      const todo = rows.reduce((sum, row) => sum + (row.indexOnly || 0) + (row.unprocessed || 0) + (row.needsCheck && !row.unprocessed ? 1 : 0), 0)
      return <div className="space-y-5">
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat icon="layers" label="活跃任务卡" value={ws.taskCards.filter(card => card.active).length} />
          <Stat icon="checkCircle" label="正常覆盖来源" value={healthy} tone="ok" />
          <Stat icon="alert" label="异常/缺失覆盖" value={gaps} tone={gaps ? 'danger' : 'neutral'} />
          <Stat icon="inbox" label="待导入/待核对" value={todo} tone={todo ? 'warn' : 'neutral'} />
        </dl>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs label="监测视图" value={tab} onChange={setTab} tabs={[
            { id: 'coverage', label: '覆盖与值班', icon: 'pulse' },
            ...(ws.agent ? [{ id: 'schedules', label: '持续排程', icon: 'calendar', count: schedules.length }] : []),
            { id: 'cards', label: '任务卡配置', icon: 'settings', count: ws.taskCards.length }
          ]} />
          {tab === 'cards' && configurable && <Button icon="plus" onClick={() => setDrawer({ type: 'card' })}>新建任务卡</Button>}
          {!configurable && <span className="muted">排程、导入和任务卡由 BD 人员或管理员管理。</span>}
        </div>

        <div key={tab} className="animate-fade-up space-y-4">
          {tab === 'coverage' && <>
            {coverage?.impact && cards.length > 0 && <Callout tone={gaps || todo ? 'warn' : 'ok'} title={`今日覆盖 · ${coverage.mode === 'replay' ? '离线演练' : '在线'}`}>{coverage.impact}</Callout>}
            {cards.map(card => (
              <section key={card.id} className="card grid overflow-hidden xl:grid-cols-[240px_1fr]">
                <div className="flex flex-col gap-2 border-b border-line bg-subtle/70 p-4 xl:border-r xl:border-b-0">
                  <div className="flex items-center gap-2"><h3 className="text-[16px] font-semibold">{card.name}</h3><Badge>{study(card.study).domain}</Badge></div>
                  <p className="text-[13px] text-ink-2">{card.question}</p>
                  <p className="font-mono text-[12px] text-ink-3">{card.study}</p>
                  {configurable && ws.agent && <div className="mt-auto flex flex-wrap gap-2 pt-2 xl:flex-col">
                    <Button size="sm" icon="play" onClick={() => go('agent', { taskCardId: card.id })}>运行文献检索</Button>
                    <Button size="sm" icon="flask" onClick={() => setDrawer({ type: 'trial', id: card.id })}>试检检索式</Button>
                  </div>}
                </div>
                <div className="overflow-x-auto"><table className="table min-w-[900px] table-fixed"><colgroup>{[150, 112, 84, 112, 140, 128, 120].map((w, i) => <col key={i} style={{ width: w }} />)}<col /></colgroup>
                  <thead><tr><th>来源</th><th>状态</th><th>近期</th><th>覆盖至</th><th>最后成功</th><th>本轮</th><th>待处理</th><th>说明</th></tr></thead>
                  <tbody>{card.sources.map(source => <CoverageRow key={source.kind} source={source} configurable={configurable}
                    onImport={() => setDrawer({ type: 'import', kind: source.kind, study: card.study })} />)}</tbody>
                </table></div>
              </section>
            ))}
            {!cards.length && <div className="card"><Empty icon="pulse">还没有启用的任务卡。</Empty></div>}
          </>}

          {tab === 'schedules' && (schedules.length ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {schedules.map(schedule => (
              <article key={schedule.id} className="card flex flex-col gap-2.5 p-4">
                <div className="flex items-center gap-2">
                  <span className="grid size-8 place-items-center rounded-lg bg-sunken text-ink-2"><Icon name={kindIcons[schedule.kind]} /></span>
                  <strong className="flex-1 font-semibold">{study(schedule.study).name} · {sourceKinds[schedule.kind]}</strong>
                  <Badge dot tone={schedule.enabled ? 'ok' : 'neutral'}>{schedule.enabled ? '已启用' : schedule.everyMinutes ? '已暂停' : schedule.lastRunId ? '已执行' : '未执行'}</Badge>
                </div>
                <p className="text-[13px] text-ink-2">{schedule.keywords ?? ws.taskCards.find(card => card.id === schedule.taskCardId)?.keywords}</p>
                <dl className="grid grid-cols-[72px_1fr] gap-y-1 text-[12.5px] [&>dt]:text-ink-3">
                  <dt>节奏</dt><dd>{cadenceLabel(schedule)} · {schedule.mode === 'replay' ? '离线演练' : '在线'}</dd>
                  {schedule.enabled && <><dt>下次</dt><dd>{formatDate(schedule.nextAt)}</dd></>}
                  <dt>覆盖</dt><dd>{schedule.lastCompleteThrough ? `完整覆盖至 ${schedule.lastCompleteThrough}` : '待取得完整覆盖'}</dd>
                  {schedule.lastRunAt && <><dt>上次</dt><dd>计划 {formatDate(schedule.lastDueAt)} · 实际启动 {formatDate(schedule.lastRunAt)}</dd></>}
                </dl>
                <div className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-2.5">
                  {schedule.lastRunId ? <LinkButton onClick={() => go('agent', { runId: schedule.lastRunId })}>查看最近运行</LinkButton> : <span className="muted">尚未运行</span>}
                  {configurable && schedule.everyMinutes && schedule.mode === ws.agent.mode
                    ? <Button size="sm" icon={schedule.enabled ? 'pause' : 'play'} onClick={() => toggle(schedule)}>{schedule.enabled ? '暂停' : '恢复'}</Button> : null}
                </div>
              </article>
            ))}
          </div> : <div className="card"><Empty icon="calendar" action={configurable && <Button icon="plus" onClick={() => setDrawer({ type: 'schedule' })}>安排采集</Button>}>暂无排程。</Empty></div>)}

          {tab === 'cards' && <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {ws.taskCards.map(card => (
              <article key={card.id} className={cx('card flex flex-col gap-3 p-4', !card.active && 'opacity-70')}>
                <div className="flex items-center gap-2">
                  <strong className="text-[15px] font-semibold">{study(card.study).name}</strong>
                  <Badge>v{card.version}</Badge><span className="muted">{card.domain}</span>
                  <Badge className="ml-auto" dot tone={card.active ? 'ok' : 'neutral'}>{card.active ? '启用' : '停用'}</Badge>
                </div>
                <p className="text-ink-2">{card.question}</p>
                <code className="rounded-md bg-subtle px-2.5 py-1.5 text-[12px] text-ink-2">{card.keywords}</code>
                {card.endpoints?.length > 0 && <div className="flex flex-wrap gap-1">{card.endpoints.slice(0, 4).map(e => <Badge key={e}>{e}</Badge>)}
                  {card.endpoints.length > 4 && <Badge>+{card.endpoints.length - 4}</Badge>}</div>}
                <p className="muted">回看 {card.lookbackDays} 天 · {card.timezone || 'Asia/Shanghai'}</p>
                {configurable && <div className="mt-auto flex gap-2 border-t border-line pt-3">
                  <Button size="sm" icon="edit" onClick={() => setDrawer({ type: 'card', id: card.id })}>编辑</Button>
                  {card.active && ws.agent && <Button size="sm" variant="ghost" icon="flask" onClick={() => setDrawer({ type: 'trial', id: card.id })}>试检检索式</Button>}
                </div>}
              </article>
            ))}
          </div>}
        </div>
      </div>
    }}</Loaded>

    {drawer?.type === 'schedule' && <Drawer title="安排采集" onClose={close}>
      <ScheduleForm onSaved={async () => { await resource.reload(); close(); setTab('schedules'); notify('排程已保存') }} />
    </Drawer>}
    {drawer?.type === 'import' && <Drawer title="导入已取得的材料" onClose={close}><ImportForm preset={drawer} /></Drawer>}
    {drawer?.type === 'card' && <Drawer wide title={drawer.id ? `编辑任务卡 · ${study(ws.taskCards.find(c => c.id === drawer.id)?.study).name}` : '新建任务卡'} onClose={close}>
      <TaskForm card={ws.taskCards.find(card => card.id === drawer.id)} onSaved={async card => {
        setTrials(({ [card.id]: _, ...rest }) => rest)
        await reload(); setTab('cards'); notify('任务卡版本已保存，建议先试检检索式')
        setDrawer(card.active && ws.agent ? { type: 'trial', id: card.id } : null)
      }} />
    </Drawer>}
    {drawer?.type === 'trial' && <TrialDrawer card={ws.taskCards.find(card => card.id === drawer.id)} result={trials[drawer.id]}
      onResult={result => setTrials(prev => ({ ...prev, [drawer.id]: result }))} onClose={close} />}
  </>
}

function CoverageRow({ source, configurable, onImport }) {
  const { go } = useWorkspace()
  const todo = [source.waiting && `${source.waiting} 条在途`, source.indexOnly && `${source.indexOnly} 条缺正文`,
    source.unprocessed && `${source.unprocessed} 条命中未送审`, source.needsCheck && !source.unprocessed && '需人工核对'].filter(Boolean)
  const round = source.hits == null ? '—' : `${source.kind === 'registry' ? '' : `命中 ${source.hits}${source.total > source.hits ? `/${source.total}` : ''} · `}新增 ${source.added}`
  // Oldest first so the dots read left to right.
  const dots = (source.recent || []).slice().reverse().map(run => {
    const [label, color] = recent[run.coverage] || ['未完成', palette.slate]
    return { color, title: `${formatDate(run.at)} · ${label}` }
  })
  return (
    <tr>
      <th className="whitespace-nowrap"><span className="flex items-center gap-2"><Icon name={kindIcons[source.kind]} size={15} className="text-ink-3" />{source.label}</span></th>
      <td><CoverageBadge status={source.status} /></td>
      <td className="pt-3.5!">{dots.length ? <StatusDots dots={dots} label={`近 ${dots.length} 次：${dots.map(d => d.title).join('，')}`} /> : <span className="text-ink-3">—</span>}</td>
      <td>
        {source.lastCompleteThrough || <span className="text-ink-3">{source.automatic ? '尚未覆盖' : '—'}</span>}
        {source.gap && <div className="mt-1"><Badge tone="danger" className="rounded-md! whitespace-normal!">缺 {source.gap}</Badge></div>}
      </td>
      <td className="text-ink-2">{source.lastSuccessAt ? formatDate(source.lastSuccessAt) : source.lastImportAt ? `导入 ${formatDate(source.lastImportAt)}` : '—'}</td>
      <td>{round}{source.excluded > 0 && <div className="muted">累计排除 {source.excluded}</div>}</td>
      <td>{todo.length ? todo.map(text => <div key={text} className="text-warn">{text}</div>) : <span className="text-ink-3">—</span>}</td>
      <td className="text-ink-2">
        {source.note}
        {source.nextAt && <div className="muted">下次运行 {formatDate(source.nextAt)}</div>}
        <div>{source.lastRunId ? <LinkButton onClick={() => go('agent', { runId: source.lastRunId })}>明细</LinkButton>
          : !source.automatic && configurable && !['literature', 'registry'].includes(source.kind) && <LinkButton onClick={onImport}>导入</LinkButton>}</div>
      </td>
    </tr>
  )
}

function cadenceLabel({ everyMinutes, duty, timezone }) {
  if (duty) return `${duty.cadence === 'weekly' ? `每${Object.fromEntries(weekdays)[duty.weekday]}` : '每日'} ${duty.at} ${timezone || ''}`
  if (!everyMinutes) return '单次'
  if (everyMinutes === 1440) return '每日'
  if (everyMinutes === 10080) return '每周'
  return `每 ${everyMinutes} 分钟`
}

function ScheduleForm({ onSaved }) {
  const { ws, taskOptions } = useWorkspace()
  const { agent } = ws
  const supported = Object.fromEntries(Object.entries(sourceKinds).filter(([kind]) => agent.supportedSources[kind]))
  const fallback = agent.task.taskCardId ?? agent.task.study
  const [kind, setKind] = useState(Object.keys(supported)[0] || '')
  const [cardId, setCardId] = useState(taskOptions[fallback] ? fallback : Object.keys(taskOptions)[0] || '')
  const [cadence, setCadence] = useState('daily')
  const replay = agent.mode === 'replay'

  async function save(body) {
    if (body.cadence === 'custom') delete body.cadence
    if (body.startsAt) body.startsAt = new Date(body.startsAt).toISOString()
    if (body.everyMinutes !== undefined) body.everyMinutes = Number(body.everyMinutes)
    body.lookbackDays = body.lookbackDays ? Number(body.lookbackDays) : undefined
    body.keywords ||= undefined
    await post('/api/monitor/schedules', body)
    await onSaved()
  }

  return (
    <Form onSubmit={save} submit="保存排程">
      {agent.gated?.length > 0 && <Callout tone="warn">会议或企业动态的映射尚未通过试检，暂不能自动采集。</Callout>}
      <Select label="来源" name="kind" required options={supported} value={kind} onChange={e => setKind(e.target.value)}
        hint={kind === 'literature' ? '文献排程会启动 Agent 抽取候选，结果送入待审。' : '该来源只采集披露或登记变化，直接生成待审条目。'} />
      <Select label="任务卡" name="taskCardId" required options={taskOptions} value={cardId} onChange={e => setCardId(e.target.value)} />
      <Select label="值班节奏" name="cadence" value={cadence} onChange={e => setCadence(e.target.value)}
        options={{ daily: '每日', weekly: '每周', once: '只运行一次', custom: '自定义间隔' }} />
      <div className="stack rounded-lg bg-subtle p-3.5">
        {['daily', 'weekly'].includes(cadence) && <>
          <div className="grid-2">
            <Select label="星期" name="weekday" options={weekdays} defaultValue="1" className={cadence === 'weekly' ? '' : 'hidden'} />
            <Input label="执行时间" name="at" type="time" defaultValue="08:00" required />
          </div>
          <p className="muted">按任务卡时区 {ws.taskCards.find(card => card.id === cardId)?.timezone || 'Asia/Shanghai'} 执行。</p>
        </>}
        {cadence === 'custom' && <Input label="运行间隔（分钟）" name="everyMinutes" type="number" min="1" max="10080" defaultValue="720" required />}
        {['once', 'custom'].includes(cadence) && <Input label="首次运行时间" hint="留空即立即执行。" name="startsAt" type="datetime-local" />}
      </div>
      <div className="grid-2">
        <Input label="首次回看（天）" name="lookbackDays" type="number" min="1" max="90" placeholder="沿用任务卡" />
        <Input label="检索词" name="keywords" maxLength={300} placeholder="沿用任务卡" />
      </div>
      <Disclosure title="指定观察窗" icon="calendar" defaultOpen={replay}>
        <div className="grid-2">
          <Input label="起始日期" name="from" type="date" defaultValue={replay ? '2023-08-01' : ''} />
          <Input label="结束日期" name="through" type="date" defaultValue={replay ? '2024-05-31' : ''} />
        </div>
        <p className="muted">填写两端日期可固定回放窗口。留空时按最近完整覆盖日滚动。</p>
      </Disclosure>
    </Form>
  )
}

function ImportForm({ preset }) {
  const { ws, openEvent, notify } = useWorkspace()
  const [completeness, setCompleteness] = useState('excerpt')
  const [location, setLocation] = useState('')
  const studies = Object.fromEntries(Object.entries(ws.studies).map(([key, study]) => [key, `${study.name} · ${study.domain}`]))

  function changeCompleteness(value) {
    setCompleteness(value)
    if (value === 'index' && !location) setLocation('标题索引')
    else if (value !== 'index' && location === '标题索引') setLocation('')
  }
  async function save({ kind, minutes, humanDiscoveredAt, completeness, ...record }) {
    const result = await post('/api/sources/import', {
      kind, record, completeness, minutes, humanDiscoveredAt: humanDiscoveredAt ? new Date(humanDiscoveredAt).toISOString() : undefined
    })
    openEvent(result.items[0].id)
    notify(result.items[0].reused ? '同版来源已有记录' : '来源已入工作台')
  }

  return (
    <Form onSubmit={save} submit="送入工作台">
      <Select label="材料完备度" name="completeness" value={completeness} onChange={e => changeCompleteness(e.target.value)} hint={completenessHints[completeness]}
        options={{ index: '仅索引', excerpt: '已有摘录', fulltext: '有全文定位' }} />
      <div className="grid-2">
        <Select label="来源类别" name="kind" defaultValue={preset.kind || 'meeting'} options={{ meeting: '会议材料', competitor: '申办方公告', regulator: '监管文件' }} />
        <Select label="关联研究" name="study" defaultValue={preset.study || ws.agent?.task.study} options={studies} />
      </div>
      <div className="grid-2">
        <Input label="发布方" name="publisher" required maxLength={160} data-autofocus={preset.kind ? true : undefined} />
        <Input label="材料编号" name="id" required maxLength={160} />
      </div>
      <Input label="材料标题" name="title" required maxLength={500} />
      <div className="grid-2">
        <Input label="公开日" name="date" type="date" required />
        <Input label="适用辖区" name="jurisdiction" maxLength={80} />
      </div>
      <Input label="原始出处" name="url" type="url" required placeholder="https://" />
      <Input label="原文位置" name="location" required maxLength={240} value={location} onChange={e => setLocation(e.target.value)}
        placeholder={completeness === 'fulltext' ? '例如第 6 页表 2' : '例如会议摘要 Results 段'} />
      {completeness !== 'index' && <TextArea label="可核对摘录" name="text" rows={4} maxLength={6000} required />}
      <div className="grid-2">
        <Input label="人工发现时间（可选）" name="humanDiscoveredAt" type="datetime-local" />
        <MinutesField />
      </div>
    </Form>
  )
}

function TrialDrawer({ card, result, onResult, onClose }) {
  const { windowFor, study } = useWorkspace()
  const [running, setRunning] = useState(false)
  if (!card) return null
  const { from, through } = windowFor(card)
  const checks = (title, rows = [], expected) => rows.length > 0 && <section className="space-y-2">
    <h4 className="section-title">{title}</h4>
    <ul className="space-y-1.5">{rows.map((row, i) => <li key={i} className="flex items-start gap-2 text-[13px]">
      <Badge tone={row.passed == null ? 'neutral' : row.passed ? 'ok' : 'danger'}>{row.passed == null ? '需人工判断'
        : row.passed ? (expected ? '已命中' : '未误中') : (expected ? '未命中' : '误命中')}</Badge><span>{row.text}</span></li>)}</ul>
  </section>
  return (
    <Drawer title={`试检检索式 · ${study(card.study).name}`} description="试检只执行检索，不调用模型，也不生成待审条目。" onClose={onClose}>
      <Form submit="试检检索式" submitIcon="flask" onSubmit={async body => {
        setRunning(true)
        try { onResult(await post(`/api/tasks/${card.id}/trial-search`, body)) } finally { setRunning(false) }
      }}>
        <div className="grid-2">
          <Input label="试检开始" type="date" name="from" defaultValue={from} required />
          <Input label="试检结束" type="date" name="through" defaultValue={through} required />
        </div>
      </Form>
      <div aria-live="polite" className="mt-6 space-y-4">
        {running ? <div className="space-y-2"><p className="muted">正在试检…</p><div className="skeleton h-16" /><div className="skeleton h-10" /></div>
          : result?.error ? <p className="form-error">试检失败：{result.error}</p>
          : result && <>
            <div className="flex items-center justify-between rounded-xl bg-subtle p-4">
              <div><div className="text-2xl font-semibold">{result.count} <span className="text-sm font-normal text-ink-2">条命中</span></div>
                <div className="muted">{result.from} 至 {result.through}</div></div>
              <Badge dot tone={result.complete ? 'ok' : 'warn'}>{result.complete ? '覆盖完整' : '覆盖未完成'}</Badge>
            </div>
            <PathList paths={result.paths} />
            {checks('已知正例', result.positives, true)}{checks('已知反例', result.negatives, false)}
            {result.sample.length > 0 && <section className="space-y-2"><h4 className="section-title">命中示例</h4>
              <ul className="divide-y divide-line">{result.sample.map(row => <li key={row.pmid} className="py-2 text-[13px]">
                <div className="muted">{row.date}</div><External href={`https://pubmed.ncbi.nlm.nih.gov/${row.pmid}/`}>{row.title}</External></li>)}</ul></section>}
          </>}
      </div>
    </Drawer>
  )
}

const taskSteps = ['基本信息', '检索与规则', '终点与同义词', '正反例与演练窗']
const listFields = ['endpoints', 'synonyms', 'openQuestions', 'questionTerms', 'knownPositives', 'knownNegatives']

function TaskForm({ card, onSaved }) {
  const [step, setStep] = useState(0)
  const rules = Object.entries(card?.priorityRules || {}).map(([endpoint, priority]) => `${endpoint}=${priority}`).join('\n')
  const list = (name, label, placeholder) => <TextArea label={label} name={name} rows={3} placeholder={placeholder} defaultValue={(card?.[name] || []).join('\n')} />
  const input = (name, label, placeholder) => <Input label={label} name={name} maxLength={1200} placeholder={placeholder} defaultValue={card?.[name]} />

  // Reveal the step holding the first invalid field before the browser reports it.
  async function save(body, _, __, form) {
    const invalid = form.querySelector('input:invalid, select:invalid, textarea:invalid')
    if (invalid) {
      setStep(Number(invalid.closest('[data-step]').dataset.step))
      setTimeout(() => invalid.reportValidity(), 0)
      return
    }
    const lines = value => (value || '').split('\n').map(line => line.trim()).filter(Boolean)
    body.active = body.active === 'on'
    body.lookbackDays = Number(body.lookbackDays)
    for (const name of listFields) body[name] = lines(body[name])
    body.priorityRules = Object.fromEntries(lines(body.priorityRules).map(line => {
      const [field, priority] = line.split('=').map(part => part.trim())
      if (!field || !priority) { setStep(2); throw new Error('每条优先级规则请填写终点与优先级，中间用等号连接。') }
      return [field, priority]
    }))
    await onSaved(await (card ? patch(`/api/tasks/${card.id}`, body) : post('/api/tasks', body)))
  }

  const panel = (index, children) => <fieldset data-step={index} hidden={index !== step}><legend className="mb-4 text-[15px] font-semibold">{taskSteps[index]}</legend><div className="stack animate-fade-up">{children}</div></fieldset>
  return (
    <div>
      <Stepper steps={taskSteps} step={step} onStep={setStep} />
      <Form noValidate onSubmit={save} footer={<>
        {step > 0 && <Button icon="left" onClick={() => setStep(step - 1)}>上一步</Button>}
        {step < 3 && <Button variant={card ? 'secondary' : 'primary'} iconRight="right" onClick={() => setStep(step + 1)}>下一步</Button>}
        <Submit className="ml-auto" variant={card || step === 3 ? 'primary' : 'secondary'}>{card ? '保存新版本' : '创建任务卡'}</Submit>
      </>}>
        {panel(0, <>
          {!card && <>
            <div className="grid-2">
              <Input label="登记号" name="study" pattern="NCT[0-9]{8}" required placeholder="NCT00000000" />
              <Input label="新研究名称" name="name" maxLength={160} required />
            </div>
            <Input label="研究主题" name="topic" maxLength={1200} />
            <div className="grid-2">
              <TextArea label="研究设计" name="design" maxLength={1200} />
              <TextArea label="研究人群" name="population" maxLength={1200} />
            </div>
            <Input label="研究组别" name="arms" maxLength={1200} />
          </>}
          <Input label="领域" name="domain" maxLength={100} required defaultValue={card?.domain} />
          <TextArea label="监测问题" name="question" rows={3} maxLength={1200} required defaultValue={card?.question} />
          <div className="grid-2">
            <Input label="回看天数" name="lookbackDays" type="number" min="1" max="90" required defaultValue={card?.lookbackDays || 7} />
            <Input label="时区" name="timezone" required defaultValue={card?.timezone || 'Asia/Shanghai'} />
          </div>
          <Check label="启用任务卡" name="active" defaultChecked={card?.active !== false} />
        </>)}
        {panel(1, <>
          <Input label="检索词" name="keywords" maxLength={300} required defaultValue={card?.keywords} />
          {input('trackingQuery', '研究追踪检索式', '留空时按登记号追踪')}
          {input('populationQuery', '人群与干预检索式', '例如 obesity[tiab] AND semaglutide[tiab]')}
          {list('questionTerms', '未解问题检索词（英文，每行一项）')}
          <Select label="日期纳入规则" name="dateRule" defaultValue={card?.dateRule || 'indexed'}
            options={{ indexed: '发表日或收录日在窗口内（含迟收录）', published: '只看发表日' }} />
          <div className="grid-2">{input('populationRule', '人群规则')}{input('interventionRule', '干预规则')}{input('comparatorRule', '对照规则')}</div>
        </>)}
        {panel(2, <>
          <div className="grid-2">{list('endpoints', '终点（每行一项）')}{list('synonyms', '同义词（每行一项）')}</div>
          <TextArea label="优先级规则（每行一项）" name="priorityRules" rows={3} placeholder="总生存期=当日核实" defaultValue={rules} />
          {list('openQuestions', '未解问题（每行一项）')}
        </>)}
        {panel(3, <>
          {list('knownPositives', '已知正例（每行一项，含 PMID 可自动核对）', 'PMID 38796653')}
          {list('knownNegatives', '已知反例（每行一项，含 PMID 可自动核对）')}
          <div className="grid-2">
            <Input label="演练开始" name="replayFrom" type="date" defaultValue={card?.replayFrom} />
            <Input label="演练结束" name="replayThrough" type="date" defaultValue={card?.replayThrough} />
          </div>
        </>)}
      </Form>
    </div>
  )
}
