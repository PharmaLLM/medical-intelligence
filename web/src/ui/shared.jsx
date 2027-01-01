import { useWorkspace } from '../lib/workspace.jsx'
import { correctionStatus, cx, daysUntil } from '../lib/format.js'
import { Badge, Button, Callout, Empty, External, Icon, LinkButton, Skeleton } from './index.jsx'

export function Loaded({ resource, children }) {
  if (resource.data) return children(resource.data)
  if (resource.error) return <div className="card"><Empty icon="alert" action={<Button onClick={resource.reload}>重试</Button>}>{resource.error.message}</Empty></div>
  return <Skeleton />
}

export function IssuesBanner() {
  const issues = useWorkspace().ws.agent?.issues || []
  if (!issues.length) return null
  return <Callout tone="warn" title="配置提醒" role="note" className="mb-4">{issues.map(issue => <p key={issue}>{issue}</p>)}</Callout>
}

export function SourceLinks({ ids, sources }) {
  const seen = new Set()
  return ids.map(id => {
    const source = sources[id]
    if (!source) return null
    const label = source.identifier || source.type
    if (seen.has(label)) return null
    seen.add(label)
    return <External key={id} href={source.url} title={`${source.title} · ${source.location}`} className="text-[13px]">{label}</External>
  })
}

export function FieldChanges({ changes = [], onLocate }) {
  if (!changes.length) return null
  return (
    <ul className="space-y-1 text-[13px]">
      {changes.map((change, index) => (
        <li key={index} className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-ink-3">{change.label}</span>
          <span className="text-ink-3">{change.previous || '未记录'}</span>
          <span aria-label="改为">→</span>
          <strong className="font-medium">{change.value}</strong>
          {onLocate && <LinkButton onClick={() => onLocate(change.sourceId)}>依据</LinkButton>}
        </li>
      ))}
    </ul>
  )
}

export function CorrectionNotice({ target }) {
  const { go } = useWorkspace()
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-danger-line bg-danger-tint px-3 py-2">
      <Badge tone="danger" dot>{correctionStatus(target)}</Badge>
      <LinkButton onClick={() => go('quality', { correctionId: target.correctionId })}>查看勘误记录</LinkButton>
      {target.replacementBriefId && <LinkButton onClick={() => go('briefs', { briefId: target.replacementBriefId })}>更正简报 #{target.replacementBriefId}</LinkButton>}
    </div>
  )
}

export function PathList({ paths = [] }) {
  if (!paths.length) return null
  return (
    <ul className="space-y-2">
      {paths.map((path, index) => (
        <li key={index} className="rounded-lg bg-subtle px-3 py-2 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="font-medium">{path.path}</strong>
            {path.failed ? <Badge tone="danger">失败</Badge> : <>
              <span className="text-ink-2">{path.hits} 条{path.total > path.hits && `（来源共 ${path.total} 条）`}{path.pages > 1 && ` · ${path.pages} 页`}</span>
              <Badge tone={path.complete ? 'ok' : 'warn'}>{path.complete ? '完整' : '未完成'}</Badge>
            </>}
          </div>
          {path.query && <code className="mt-1 block text-[12px] break-all text-ink-3">{path.query}</code>}
          {path.reason && <p className="mt-1 text-warn">{path.reason}</p>}
        </li>
      ))}
    </ul>
  )
}

export function Deadline({ task, short }) {
  if (!task.dueDate) return null
  const days = daysUntil(task.dueDate)
  const open = !task.closedAt
  const tone = open && days < 0 ? 'text-danger font-medium' : open && days <= 2 ? 'text-warn font-medium' : ''
  const label = !open ? `期限 ${task.dueDate}` : days < 0 ? `逾期 ${-days} 天` : days === 0 ? '今天到期'
    : short || days <= 2 ? `剩 ${days} 天` : `期限 ${task.dueDate}`
  return <span className={cx('inline-flex items-center gap-1 whitespace-nowrap', tone)} title={`期限 ${task.dueDate}`}>
    <Icon name="clock" size={12} />{label}{!short && open && days <= 2 && ` · ${task.dueDate}`}
  </span>
}
