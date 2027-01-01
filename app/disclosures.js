import { createHash } from 'node:crypto'
import { insertEvent, logWork } from './store.js'
import { citedResultEvidence, publishedResults } from './evidence.js'

export const sourceKinds = {
  literature: '文献',
  registry: '试验登记',
  meeting: '学术会议',
  competitor: '企业及竞品动态'
}

export const disclosureLabels = {
  registry: '登记更新', meeting: '会议披露', competitor: '申办方声明', regulator: '监管公告'
}

export function isDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

export function sourceRecord(input) {
  const { study, date, jurisdiction, id, publisher, title, location, text } = input
  if (typeof study !== 'string' || !/^NCT\d{8}$/.test(study) || !isDay(date) || ![id, publisher, title, location].every(required) ||
      (text !== undefined && !required(text))) throw new TypeError('来源记录缺少有效的研究、日期、发布方、标题、编号或定位。')
  const url = new URL(input.url)
  if (url.protocol !== 'https:' || url.username || url.password) throw new TypeError('请提供有效的 HTTPS 原始出处。')
  return {
    id: id.trim().slice(0, 160), study, date, publisher: publisher.trim().slice(0, 160),
    title: title.trim().slice(0, 500), location: location.trim().slice(0, 240), url: url.toString(),
    text: text?.trim().slice(0, 6000) || '',
    jurisdiction: typeof jurisdiction === 'string' ? jurisdiction.trim().slice(0, 80) : ''
  }
}

export function saveDisclosure(db, kind, record, { origin, provider, tool, actor, runId, humanDiscoveredAt, firstHitAt, taskCardId, taskCardVersion, minutes }) {
  const key = `${kind}:${record.study}:${record.publisher}:${record.id}`
  const version = versionId(JSON.stringify(record))
  const id = `source-${origin === 'replay' ? 'replay' : 'material'}-${versionId(key)}-${version}`
  const sourceId = `${id}-original`
  const type = disclosureLabels[kind]
  const existing = db.prepare('SELECT id FROM events WHERE id = ?').get(id)
  if (existing) {
    if (humanDiscoveredAt || firstHitAt) recordDiscovery(db, existing.id, humanDiscoveredAt, firstHitAt)
    logWork(db, existing.id, 'import', 'analyst', actor, minutes)
    return { id: existing.id, reused: true, indexOnly: !record.text }
  }
  const reference = publishedResults(db, { study: record.study, origin, through: record.date, excluding: id })
    .find(event => event.disclosureKey === key)
  const previous = reference?.after
  const before = previous ?? {
    endpoint: '既有披露', stage: '当前来源', leading: '未见已签发版本', interval: '', pValue: '',
    result: '保留已签发的研究结果。', scope: '', sources: []
  }
  const after = {
    id, study: record.study, endpoint: type, stage: record.publisher, leading: record.text ? '取得可核对摘录' : '仅索引',
    result: record.title, interval: '', pValue: '', scope: record.text || '需要获准的正文或摘要。', sources: [sourceId]
  }
  const evidence = { ...citedResultEvidence(reference), [sourceId]: {
    type, identifier: record.id, date: record.date, title: record.title, url: record.url, location: record.location,
    text: after.scope, provider, tool, version
  } }
  const boundaries = {
    registry: '登记更新可说明研究状态或字段发生变化。登记字段本身无法证明新的临床结果。',
    meeting: '记录会议材料当前可见的内容。后续正式论文可能补齐分析口径、分母和安全性。',
    competitor: '按申办方披露记录。医学结果和监管决定须另查对应论文或监管原件。',
    regulator: `监管信息适用地区为${record.jurisdiction || '原文件所列辖区'}。请按原文件核对适应证及批准状态。`
  }
  const event = {
    id, study: record.study, title: record.title, date: record.date, type, priority: '周审',
    before, after, evidence, disclosureKey: key, origin, runId, taskCardId, taskCardVersion, importedBy: actor, indexOnly: !record.text,
    relation: previous ? '同一披露的新版本' : '该来源的首次披露',
    summary: record.text || '已发现来源索引，等待取得可核对的正文或摘要。',
    boundary: boundaries[kind], taskKind: record.text ? '核对后续披露' : '正文待获取',
    task: record.text ? '在后续正式发表或登记更新中核对本次披露。' : '取得获准正文后用同一发布方和来源编号提交新版本。'
  }
  const status = record.text ? 'pending' : 'needs_evidence'
  const result = insertEvent(db, event, {
    status, actor, minutes, humanDiscoveredAt, firstHitAt,
    discoverySource: origin === 'manual' ? 'human_first' : origin === 'live' ? 'agent_proactive' : 'unknown'
  })
  return { id, reused: !result.changes, indexOnly: !record.text }
}

function versionId(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}

function required(value) {
  return typeof value === 'string' && Boolean(value.trim())
}

function recordDiscovery(db, id, humanDiscoveredAt, firstHitAt) {
  const row = db.prepare(`
    SELECT first_hit_at, first_surfaced_at, human_discovered_at, discovery_source FROM events WHERE id = ?
  `).get(id)
  const hit = firstHitAt && (!row.first_hit_at || firstHitAt < row.first_hit_at) ? firstHitAt : row.first_hit_at
  const human = humanDiscoveredAt && (!row.human_discovered_at || humanDiscoveredAt < row.human_discovered_at)
    ? humanDiscoveredAt : row.human_discovered_at
  const source = row.discovery_source === 'human_first' || (human && row.first_surfaced_at && human <= row.first_surfaced_at)
    ? 'human_first' : row.discovery_source
  db.prepare('UPDATE events SET first_hit_at = ?, human_discovered_at = ?, discovery_source = ? WHERE id = ?')
    .run(hit, human, source, id)
}
