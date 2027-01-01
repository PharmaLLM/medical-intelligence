export { replayRoleText } from '@shared/replay-role-text.js'

export const statuses = {
  pending: '待审', approved: '待签发', revised: '待签发',
  needs_evidence: '待补检', excluded: '已排除', published: '已签发'
}
export const statusTones = {
  pending: 'accent', approved: 'violet', revised: 'violet', needs_evidence: 'warn', excluded: 'neutral', published: 'ok'
}
export const decisions = {
  approved: '接受', revised: '改写后接受', needs_evidence: '退回补检', excluded: '排除',
  withdrawn: '撤回待签发', reopened: '因勘误重开'
}
export const sourceKinds = { literature: '文献', registry: '试验登记', meeting: '学术会议', competitor: '企业与竞品' }
export const kindIcons = { literature: 'literature', registry: 'registry', meeting: 'meeting', competitor: 'company', regulator: 'shield' }
export const roleLabels = { admin: '管理员', analyst: 'BD 人员', reviewer: '医学复核人', signer: '签发人' }
export const quickReason = '已核对本次标注的依据。'

export const runStatuses = { running: '运行中', ready: '已送审', observed: '已巡检', needs_evidence: '待核实', failed: '运行失败' }
export const runTones = { running: 'accent', ready: 'ok', observed: 'neutral', needs_evidence: 'warn', failed: 'danger' }

export const coverageTones = {
  完整: 'ok', 零命中: 'ok', 失败: 'danger', 处理失败: 'danger',
  部分覆盖: 'warn', 已截断: 'warn', 仅索引: 'warn', 待运行: 'warn', 运行中: 'accent'
}

export const cx = (...names) => names.filter(Boolean).join(' ')

export function formatDate(value) {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))
}

export function localDay(offset = 0) {
  return new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE')
}

export function daysUntil(day) {
  return Math.round((Date.parse(day) - Date.parse(localDay())) / 86_400_000)
}

export function originLabel(item) {
  return item.origin === 'live' ? '在线采集' : item.origin === 'replay' ? '离线演练'
    : item.origin === 'manual' ? '人工导入' : '历史案例'
}

export function taskStatus(item) {
  if (item.status === 'published' && item.taskKind === '等待读出') return '已关闭 · 最终结果已签发'
  return item.taskKind
}

export function correctionStatus(target) {
  if (target.replacementBriefId) return '已签发更正'
  if (target.decision === 'affected') return '待更正签发'
  if (target.decision === 'unaffected') return '结论不受影响'
  return '待核对'
}

export function evidenceIds(event) {
  return [...new Set([...event.after.sources, ...event.before.sources])]
}

export function materialFields(fields) {
  return Object.fromEntries(['title', 'identifier', 'version', 'location', 'url', 'text']
    .map(key => [key, fields.get(`material.${key}`)]))
}

export function weekWindow() {
  const now = new Date()
  const start = new Date(now)
  start.setDate(now.getDate() - ((now.getDay() || 7) - 1))
  return { from: start.toLocaleDateString('sv-SE'), through: now.toLocaleDateString('sv-SE'), domain: '', excludeReplay: '1' }
}

export function queueQuery(actor, filter, domain, page) {
  const params = new URLSearchParams({ page })
  if (filter === 'mine') {
    params.set('assignee', actor.username)
    params.set('status', 'needs_evidence')
  } else if (filter !== 'all') params.set('status', filter)
  if (domain !== 'all') params.set('domain', domain)
  return params
}

export const readyCount = counts => (counts.approved || 0) + (counts.revised || 0)

export const percent = value => value == null ? '—' : `${Math.round(value * 100)}%`

export function taskWindow(agent, card) {
  const task = agent?.task || {}
  if (agent?.mode === 'replay') return { from: card?.replayFrom || task.from, through: card?.replayThrough || task.through }
  const day = offset => new Date(Date.now() - offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: card?.timezone || 'Asia/Shanghai' })
  return { from: day(card?.lookbackDays || 7), through: day(0) }
}

export function scrollBehavior() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}
