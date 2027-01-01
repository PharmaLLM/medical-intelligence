import { request } from '../lib/api.js'
import { formatDate, sourceKinds } from '../lib/format.js'
import { useData, useWorkspace } from '../lib/workspace.jsx'
import { Card, LinkButton, PageHeader, Stat } from '../ui/index.jsx'
import { Loaded } from '../ui/shared.jsx'
import { TaskRow } from './Evidence.jsx'

const Row = ({ children, meta, danger }) => (
  <div className="border-b border-line pb-2.5 last:border-0 last:pb-0">
    <div>{children}</div><div className={danger ? 'text-[12.5px] text-danger' : 'muted'}>{meta}</div>
  </div>
)

export default function Owner() {
  const { ws, study, go, openEvent, refresh } = useWorkspace()
  const resource = useData(async () => {
    const [owner, audit] = await Promise.all([request('/api/workspace/owner'), request('/api/audit')])
    return { owner, audit }
  }, [])
  const reload = () => Promise.all([refresh(), resource.reload()])
  const name = id => study(id).name
  const link = item => <LinkButton arrow={false} onClick={() => openEvent(item.id)}>{item.title}</LinkButton>
  const event = item => <Row key={item.id} meta={`${name(item.study)} · ${item.date} · ${item.priority}`}>{link(item)}</Row>
  const panel = (title, icon, count, rows, empty) => <Card title={title} icon={icon} extra={`${count} 条`}>{rows.length ? rows : <p className="muted">{empty}</p>}</Card>
  const readable = value => {
    const text = String(value || '')
    if (/[a-f0-9]{8}-?[a-f0-9]{4}/.test(text) && !/\s/.test(text)) return '—'
    return text.replace(/NCT\d{8}/g, name).replace(/\b(literature|registry|meeting|competitor)\b/g, kind => sourceKinds[kind])
  }

  return <>
    <PageHeader title="负责人视图" description="未决事项、逾期补检、待签发条目和异常运行。" />
    <Loaded resource={resource}>{({ owner, audit }) => {
      const overdue = owner.overdue.length + owner.overdueTasks.length
      return <div className="space-y-5">
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="待审" icon="inbox" value={owner.pending.total} tone="accent" />
          <Stat label="待补检" icon="search" value={owner.waiting.total} tone="warn" />
          <Stat label="逾期" icon="alert" value={overdue} tone={overdue ? 'danger' : 'neutral'} />
          <Stat label="待签发" icon="send" value={owner.ready.total} tone="violet" />
        </dl>
        <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
          {panel('逾期补检与跟进', 'alert', overdue, [
            ...owner.overdue.map(item => <Row key={item.id} danger meta={`${item.assigneeName} · 逾期自 ${item.dueDate}`}>{link(item)}</Row>),
            ...owner.overdueTasks.map((task, i) => <Row key={task.id || i} danger meta={`${task.owner || ''} · 逾期自 ${task.dueDate}`}>{task.question}</Row>)
          ], '没有逾期事项。')}
          {panel('最近失败或不完整的运行', 'pulse', owner.failed.length, owner.failed.map(run =>
            <Row key={run.id} meta={run.note}><LinkButton arrow={false} onClick={() => go('agent', { runId: run.id })}>{name(run.study)} · {formatDate(run.createdAt)}</LinkButton></Row>), '最近没有异常运行。')}
          {panel('待复核', 'inbox', owner.pending.total, owner.pending.items.map(event), '没有待复核条目。')}
          {panel('待签发', 'send', owner.ready.total, owner.ready.items.map(event), '没有待签发条目。')}
          {panel('待补检', 'search', owner.waiting.total, owner.waiting.items.map(item =>
            <Row key={item.id} meta={item.supplement ? `${item.supplement.assigneeName} · 期限 ${item.supplement.dueDate}` : '正文待获取'}>{link(item)}</Row>), '没有待补检条目。')}
          {panel('跨周跟进', 'flag', owner.tasks.length, owner.tasks.map(task => <TaskRow key={task.id} task={task} onDone={reload} />), '没有进行中的跟进。')}
        </div>
        <Card title="操作审计" icon="shield" extra={`最近 ${audit.length} 条`} flush className="overflow-hidden">
          <div className="max-h-[560px] overflow-auto"><table className="table">
            <thead className="sticky top-0"><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>说明</th></tr></thead>
            <tbody>
              {audit.map((row, i) => <tr key={i}>
                <td className="whitespace-nowrap text-ink-3">{formatDate(row.at)}</td>
                <td className="whitespace-nowrap">{ws.team?.find(member => member.username === row.actor)?.name || row.actor || '—'}</td>
                <td className="font-medium whitespace-nowrap">{row.action}</td>
                <td title={row.target}>{readable(row.target)}</td><td className="text-ink-2">{readable(row.detail)}</td>
              </tr>)}
              {!audit.length && <tr><td colSpan={5} className="text-ink-3">暂无记录。</td></tr>}
            </tbody>
          </table></div>
        </Card>
      </div>
    }}</Loaded>
  </>
}
