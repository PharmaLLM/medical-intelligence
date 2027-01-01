import { useState } from 'react'
import { patch, post, remove, request } from '../lib/api.js'
import { cx, formatDate, materialFields, replayRoleText, statuses } from '../lib/format.js'
import { useData, useSession, useWorkspace } from '../lib/workspace.jsx'
import { Badge, Button, Callout, Card, Drawer, Empty, External, Form, FormSection, Icon, Input, LinkButton, MaterialFields, Metrics,
  PageHeader, Pager, Select, StatusBadge, Submit, TextArea, useFeedback } from '../ui/index.jsx'
import { Deadline, Loaded, SourceLinks } from '../ui/shared.jsx'

const replacement = row => row.corrections?.find(target => target.replacementBriefId)
const dots = { accent: '#2563EB', ok: '#0D9488', warn: '#F59E0B', danger: '#E11D48', neutral: '#94A3B8' }
const statusDots = { pending: dots.accent, needs_evidence: dots.warn, approved: '#7C3AED', revised: '#7C3AED', published: dots.ok, baseline: dots.accent }

function evidenceStatus(row) {
  if (row.baseline) return ['演练基线', 'accent']
  if (row.confirmed) return ['已确认基线', 'accent']
  if (replacement(row)) return ['已由更正版替代', 'neutral']
  if (row.corrections?.some(target => target.decision === 'affected')) return ['待更正签发', 'danger']
  if (row.corrections?.some(target => !target.decision)) return ['勘误待核对', 'warn']
  return ['签发纳入', 'ok']
}

export default function Evidence() {
  const { ws, allowed, go, openEvent, refresh, notify, fail } = useWorkspace()
  const { confirm } = useFeedback()
  const [page, setPage] = useSession('evidencePage', 1)
  const [selected, setSelected] = useSession('study', undefined)
  const [drawer, setDrawer] = useState(null)
  const resource = useData(() => request(`/api/evidence?page=${page}`), [page])
  const reload = () => Promise.all([refresh(), resource.reload()])
  const done = async message => { await reload(); setDrawer(null); notify(message) }
  const canConfirm = allowed('reviewer', 'signer')

  async function withdraw(id) {
    if (!await confirm('撤回这条基线？后续检索将不再用它比较。', { title: '撤回基线', action: '撤回', danger: true })) return
    try { await remove(`/api/baselines/${id}`); await reload(); notify('基线已撤回') } catch (error) { fail(error) }
  }

  return <Loaded resource={resource}>{evidence => {
    const tasksAll = evidence.tasks || []
    const groups = Object.entries(ws.studies).map(([id, study]) => ({
      id, study,
      rows: evidence.items.filter(row => row.study === id).sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))),
      tasks: tasksAll.filter(task => task.study === id),
      inflight: (evidence.followups || []).filter(item => item.study === id),
      timeline: (evidence.timeline || []).filter(item => item.study === id)
    }))
    const current = groups.find(group => group.id === selected) || groups.find(group => group.rows.length) || groups[0]
    return <>
      <PageHeader title="证据库" description="按研究查看已确认的基线、历史分析与后续追踪。">
        <Metrics items={[
          { label: '有证据的研究', value: new Set(evidence.items.map(row => row.study)).size, tone: 'accent' },
          { label: '证据条目', value: evidence.items.length, tone: 'ok' },
          { label: '进行中跟进', value: tasksAll.filter(task => !task.closedAt).length, tone: 'warn' }]} />
      </PageHeader>
      {!current ? <div className="card"><Empty icon="library">还没有研究。</Empty></div> : <>
        <div role="tablist" aria-label="选择研究" className="mb-5 flex flex-wrap gap-3">
          {groups.map(group => {
            const open = group.tasks.filter(task => !task.closedAt).length
            const active = group.id === current.id
            return (
              <button key={group.id} type="button" role="tab" aria-selected={active} onClick={() => setSelected(group.id)}
                className={cx('min-w-52 max-sm:min-w-0 max-sm:flex-1 rounded-xl border px-4 py-3 text-left transition', active ? 'border-accent bg-white shadow-raised ring-1 ring-accent' : 'border-line bg-white/70 hover:bg-white')}>
                <span className="flex items-center justify-between gap-3"><strong className="font-semibold">{group.study.name}</strong><Badge tone={active ? 'accent' : 'neutral'}>{group.study.domain}</Badge></span>
                <span className="muted mt-1 block">{group.rows.length} 条证据 · {open} 项跟进</span>
              </button>
            )
          })}
        </div>

        <div key={current.id} className="grid animate-fade-up items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="space-y-5">
            <section className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="muted"><External href={`https://clinicaltrials.gov/study/${current.id}`} className="font-mono">{current.id}</External> · {current.rows.length} 条证据，计 {current.rows.length ? 1 : 0} 项研究</p>
                  <h2 className="mt-1 text-[18px] leading-snug font-semibold">{current.study.question || current.study.name}</h2>
                </div>
                {canConfirm && <Button variant="primary" icon="plus" onClick={() => setDrawer('baseline')}>确认基线</Button>}
              </div>
              <div className="mt-3 grid gap-3 text-[13px] text-ink-2 md:grid-cols-2">
                {current.study.design && <p><span className="block text-[12px] font-medium text-ink-3">研究设计</span>{current.study.design}</p>}
                {current.study.population && <p><span className="block text-[12px] font-medium text-ink-3">研究人群</span>{current.study.population}</p>}
              </div>
            </section>

            <Card title="证据演进" icon="timeline" bodyClass="p-5!">
              {current.rows.length ? <ol className="timeline gap-5!">{current.rows.map((row, i) => {
                const [label, tone] = evidenceStatus(row)
                const newer = replacement(row)
                return (
                  <li key={i} style={{ '--dot': dots[tone] }}>
                    <div className="rounded-xl border border-line">
                      {newer && <div className="flex flex-wrap items-center gap-2 rounded-t-xl border-b border-line bg-sunken px-4 py-2 text-[12.5px] text-ink-2">
                        <Icon name="info" size={14} />已被更正版替代 ·<LinkButton onClick={() => go('briefs', { briefId: newer.replacementBriefId })}>查看新版</LinkButton></div>}
                      <div className={cx('space-y-1.5 p-4', newer && 'opacity-65')}>
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-[15px] font-semibold">{row.endpoint}</strong><Badge tone={tone} dot>{label}</Badge>
                          {row.date && <span className="muted ml-auto">{row.date}</span>}
                        </div>
                        {row.stage && <p className="muted">{row.stage}</p>}
                        {(row.leading || row.interval || row.pValue) && <p className="flex flex-wrap items-baseline gap-x-3">
                          {row.leading && <span className="text-lg font-bold tracking-tight">{row.leading}</span>}
                          <span className="text-[13px] text-ink-2">{[row.interval, row.pValue].filter(Boolean).join(' · ')}</span></p>}
                        {row.result && <p>{row.result}</p>}
                        {row.scope && <p className="text-[13px] whitespace-pre-line text-ink-2">{row.scope}</p>}
                        {row.safety && <p className="text-[13px] text-ink-2">{row.safety}</p>}
                        {row.conclusion && <p className="rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink-2">{row.conclusion}</p>}
                        {row.confirmed && <p className="muted">{row.confirmedBy} 确认于 {formatDate(row.confirmedAt)}</p>}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1.5">
                          <SourceLinks ids={row.sources} sources={evidence.sources} />
                          {row.briefId && <LinkButton onClick={() => go('briefs', { briefId: row.briefId })}>简报 #{row.briefId}</LinkButton>}
                          {row.confirmed && canConfirm && <LinkButton arrow={false} className="ml-auto text-danger!" onClick={() => withdraw(row.id)}>撤回基线</LinkButton>}
                        </div>
                      </div>
                    </div>
                  </li>
                )
              })}</ol> : <Empty icon="library">尚无已确认基线或签发结果。首批在线结果会标为“建立基线”。{!canConfirm && '基线由医学复核人或签发人确认。'}</Empty>}
            </Card>
            <Pager {...evidence} onChange={setPage} />
          </div>

          <div className="space-y-5">
            <Card title="跟进清单" icon="flag" extra={<Button size="sm" icon="plus" onClick={() => setDrawer('followup')}>新增跟进</Button>}>
              {current.tasks.map(task => <TaskRow key={task.id} task={task} onDone={reload} />)}
              {current.inflight.map(item => (
                <div key={item.id} className="space-y-1 rounded-lg bg-subtle p-3 text-[13px]">
                  <div className="flex items-center gap-2"><span className="muted">在途</span><StatusBadge status={item.status} /></div>
                  <LinkButton arrow={false} onClick={() => openEvent(item.id)}>{item.title}</LinkButton>
                  {item.assigneeName && <p className="muted">{item.assigneeName} 期限 {item.dueDate}</p>}
                  <p className="text-ink-2">{replayRoleText(item, item.task)}</p>
                </div>
              ))}
              {!current.tasks.length && !current.inflight.length && <p className="muted">没有进行中的跟进。</p>}
            </Card>
            {current.timeline.length > 0 && <Card title="研究时间线" icon="clock" extra={`${current.timeline.length} 个节点`}>
              <ol className="timeline">{current.timeline.map((row, i) => (
                <li key={row.id || i} style={{ '--dot': statusDots[row.status] }}>
                  <div className="muted">{row.date} · {row.type} · {row.status === 'baseline' ? '基线' : statuses[row.status]}</div>
                  {row.id ? <LinkButton arrow={false} onClick={() => openEvent(row.id)}>{row.title}</LinkButton>
                    : <External href={row.url} className="text-[13px]">{row.title}</External>}
                </li>
              ))}</ol>
            </Card>}
          </div>
        </div>

        {drawer === 'baseline' && <Drawer wide title={`确认基线 · ${current.study.name}`}
          description="确认后，后续检索会用这条结果做比较。终点、分析集和观察窗的写法需与后续抽取保持一致。" onClose={() => setDrawer(null)}>
          <BaselineForm study={current.id} onDone={done} />
        </Drawer>}
        {drawer === 'followup' && <Drawer title={`新增跟进 · ${current.study.name}`} onClose={() => setDrawer(null)}>
          <Form submit="添加跟进" onSubmit={async body => { await post('/api/followups', { ...body, study: current.id }); await done('跟进已添加') }}>
            <Select label="类型" name="kind" defaultValue="等待读出" options={Object.fromEntries(ws.followupKinds.map(kind => [kind, kind]))} />
            <TextArea label="跟进问题" name="question" rows={3} required maxLength={1200} data-autofocus />
            <div className="grid-2">
              <Input label="跟进人" name="owner" maxLength={100} defaultValue={ws.actor?.name} />
              <Input label="期限" type="date" name="dueDate" />
            </div>
            <Input label="触发条件" name="trigger" maxLength={300} placeholder="例如正式论文发表时" />
          </Form>
        </Drawer>}
      </>}
    </>
  }}</Loaded>
}

export function TaskRow({ task, onDone }) {
  const { allowed, notify } = useWorkspace()
  const [open, setOpen] = useState(false)
  const canClose = allowed('reviewer', 'signer')
  return (
    <div className={cx('space-y-1.5 rounded-lg border border-line p-3', task.closedAt && 'bg-subtle opacity-70')}>
      <div className="flex items-center justify-between gap-2">
        <Badge tone={task.closedAt ? 'neutral' : 'warn'} dot>{task.closedAt ? '已关闭' : task.kind}</Badge>
        {!task.closedAt && <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>处理</Button>}
      </div>
      <p>{task.question}</p>
      <p className="muted flex flex-wrap items-center gap-x-3 gap-y-0.5">
        {task.owner && <span className="inline-flex items-center gap-1"><Icon name="user" size={12} />{task.owner}</span>}
        {task.trigger && <span>触发：{task.trigger}</span>}
        <Deadline task={task} />
      </p>
      {task.suggestion && !task.closedAt && <Callout tone="accent" className="py-2! text-[13px]!">{task.suggestion}</Callout>}
      {task.closedAt && <p className="muted">{task.closedBy}：{task.closeNote}</p>}
      {open && <Drawer title="处理跟进" description={task.question} onClose={() => setOpen(false)}>
        <Form onSubmit={async (body, _, action) => {
          const close = action === 'close'
          await patch(`/api/followups/${task.id}`, { ...body, close })
          await onDone(); setOpen(false); notify(close ? '跟进已关闭' : '跟进安排已保存')
        }} footer={<>
          <Submit value="update">保存安排</Submit>
          {canClose ? <Submit variant="secondary" value="close">确认关闭</Submit> : <span className="muted">由复核人或签发人关闭</span>}
        </>}>
          <div className="grid-2">
            <Input label="跟进人" name="owner" defaultValue={task.owner} maxLength={100} />
            <Input label="期限" type="date" name="dueDate" defaultValue={task.dueDate} />
          </div>
          {canClose && <TextArea label="关闭理由" name="note" rows={3} maxLength={1200} />}
        </Form>
      </Drawer>}
    </div>
  )
}

function BaselineForm({ study, onDone }) {
  const { ws } = useWorkspace()
  const endpoints = ws.taskCards.filter(card => card.study === study).flatMap(card => card.endpoints || [])
  const input = (name, label, required = false, placeholder) =>
    <Input label={label} name={name} maxLength={240} required={required} placeholder={placeholder} list={name === 'endpoint' ? 'baseline-endpoints' : undefined} />
  return (
    <Form submit="确认基线" className="gap-6!" onSubmit={async (body, fields) => {
      const values = Object.fromEntries(Object.entries(body).filter(([key]) => !key.startsWith('material.')))
      await post('/api/baselines', { ...values, study, material: materialFields(fields) })
      await onDone('基线已确认，后续检索会用它比较')
    }}>
      <datalist id="baseline-endpoints">{endpoints.map(value => <option key={value} value={value} />)}</datalist>
      <FormSection title="分析结果">
        <div className="grid-2">
          {input('endpoint', '终点', true)}<Input label="公开日期" type="date" name="date" required />
          {input('stage', '分析阶段', true, '期中分析')}{input('analysisSet', '分析集', true, '全部随机入组人群')}
          {input('timepoint', '观察时间窗')}{input('measureVersion', '量表版本')}
          {input('leading', '效应量', false, 'HR 0.80')}{input('interval', '置信区间', false, '95% CI 0.72–0.90')}
          {input('pValue', 'P 值', false, 'P < 0.001')}{input('safety', '安全性')}
        </div>
        {input('result', '各组结果', true)}
        <TextArea label="基线结论" name="note" maxLength={1200} />
      </FormSection>
      <FormSection title="原文依据"><MaterialFields /></FormSection>
    </Form>
  )
}
