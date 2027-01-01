import { runCalls } from './agent-store.js'
import { listStudies, listTaskCards } from './task-cards.js'

export const coverageLabels = {
  literature: '文献', registry: '试验登记', meeting: '学术会议',
  competitor: '企业及竞品动态', regulator: '监管文件'
}

export function coverageSnapshot(db, { mode, supportedSources, studies } = {}) {
  const runs = db.prepare('SELECT id, status, created_at, data FROM agent_runs ORDER BY created_at DESC LIMIT 600').all()
    .map(row => ({ id: row.id, status: row.status, createdAt: row.created_at, ...JSON.parse(row.data) }))
    .filter(run => !run.followup && run.trigger !== 'focused' && (!mode || run.mode === mode))
  const schedules = hasTable(db, 'monitor_schedules')
    ? db.prepare('SELECT data FROM monitor_schedules').all().map(row => JSON.parse(row.data))
      .filter(row => row.enabled && (!mode || row.mode === mode)) : []
  const events = db.prepare(`
    SELECT id, status, first_surfaced_at AS at, json_extract(data, '$.study') AS study,
      json_extract(data, '$.title') AS title,
      json_extract(data, '$.disclosureKey') AS disclosureKey, json_extract(data, '$.origin') AS origin,
      json_extract(data, '$.indexOnly') AS indexOnly, json_extract(data, '$.date') AS date
    FROM events WHERE status IN ('pending', 'needs_evidence', 'approved', 'revised', 'excluded')
      OR json_extract(data, '$.origin') = 'manual'
  `).all().filter(event => !mode || (mode === 'replay') === (event.origin === 'replay') || event.origin === 'manual')
  const names = listStudies(db)
  const cards = listTaskCards(db).filter(card => card.active && (!studies || studies.includes(card.study)))
  const snapshot = {
    generatedAt: new Date().toISOString(), mode,
    unresolved: events.filter(event => ['pending', 'needs_evidence', 'approved', 'revised'].includes(event.status) &&
      (!studies || studies.includes(event.study)))
      .map(({ id, study, title, status }) => ({ id, study, title, status })),
    cards: cards.map(card => {
      const sources = Object.entries(coverageLabels).map(([kind, label]) => sourceRow(db, {
        kind, label, card,
        runs: runs.filter(run => (run.task?.taskCardId ? run.task.taskCardId === card.id : run.task?.study === card.study) &&
          (run.sourceKind || 'literature') === kind),
        schedule: schedules.find(row => row.taskCardId === card.id && row.kind === kind),
        events: events.filter(event => event.study === card.study && (event.disclosureKey?.split(':')[0] || 'literature') === kind),
        automatic: kind !== 'regulator' && Boolean(supportedSources ? supportedSources[kind] : ['literature', 'registry'].includes(kind))
      }))
      return { id: card.id, study: card.study, name: names[card.study]?.name || card.study, question: card.question,
        owner: card.owner, timezone: card.timezone, sources }
    })
  }
  snapshot.impact = coverageImpact(snapshot)
  return snapshot
}

export function quietVerdict(snapshot) {
  if (snapshot?.unresolved?.length) return '本版仅记录覆盖情况。仍有未决事项，不能据此判断本期无变化。'
  return coverageComplete(snapshot) ? '本期在已完整覆盖的范围内未发现符合条件的新变化，无需决定。'
    : '本期没有可签发的变化，但覆盖或处理尚未完成，不能据此判断本期无变化。'
}

function sourceRow(db, { kind, label, runs, schedule, events, automatic }) {
  const open = events.filter(event => ['pending', 'needs_evidence'].includes(event.status))
  const manual = events.filter(event => event.origin === 'manual').sort((a, b) => String(b.at).localeCompare(String(a.at)))
  const base = {
    kind, label, automatic, waiting: open.length, indexOnly: open.filter(event => event.indexOnly).length,
    excluded: events.filter(event => event.status === 'excluded').length,
    manualCount: manual.length, lastImportAt: manual[0]?.at || '',
    nextAt: schedule?.nextAt || null, lastCompleteThrough: '', gap: '', note: '', hits: null, added: 0
  }
  const last = runs[0]
  if (!last) {
    return {
      ...base, status: base.indexOnly ? '仅索引' : automatic ? '待运行' : '人工导入',
      note: base.indexOnly ? `${base.indexOnly} 项材料只有索引，正文待获取。`
        : automatic ? '尚未运行。' : manual.length ? `已人工导入 ${manual.length} 项，覆盖范围以导入材料为准。` : '按获准渠道人工导入，尚无导入记录。'
    }
  }
  const success = runs.find(run => run.coverage === 'complete')
  const through = success?.task?.through || ''
  const calls = runCalls(db, last.id)
  const search = calls.find(call => call.result?.data?.records)
  const ids = last.eventIds || (last.eventId ? [last.eventId] : [])
  const reused = calls.some(call => call.operation === 'candidate' && call.result?.reused)
  const failed = last.coverage === 'failed' || (last.status === 'failed' && !last.coverage)
  const hits = search ? search.result.data.records.length : kind === 'registry' ? ids.length : null
  const status = last.status === 'running' ? '运行中' : failed ? '失败'
    : last.coverage === 'partial' ? (search?.result.data.truncated ? '已截断' : '部分覆盖')
      : last.status === 'failed' ? '处理失败'
        : base.indexOnly ? '仅索引'
          : last.coverage === 'complete' && hits === 0 && kind !== 'registry' ? '零命中' : '完整'
  const gap = last.status !== 'running' && last.coverage !== 'complete' && last.task
    ? `${through && through >= last.task.from && through < last.task.through ? nextDay(through) : last.task.from} 至 ${last.task.through}` : ''
  const reasons = (search?.result.data.paths || []).map(path => path.reason).filter(Boolean)
  return {
    ...base, status, lastRunId: last.id, lastRunAt: last.createdAt, lastSuccessAt: success?.createdAt || '',
    lastCompleteThrough: through, window: last.task ? `${last.task.from} 至 ${last.task.through}` : '',
    gap, hits, total: search?.result.data.total ?? hits, added: reused ? 0 : ids.length,
    unprocessed: last.unprocessed?.length || 0, needsCheck: last.status === 'needs_evidence' && hits !== 0 && !(last.unprocessed && !last.unprocessed.length && !last.unverified?.length),
    note: [last.note, ...new Set(reasons)].filter(Boolean).join(' '), mode: last.mode,
    recent: runs.slice(0, 5).map(run => ({ id: run.id, at: run.createdAt, coverage: run.coverage || run.status }))
  }
}

export function coverageComplete(snapshot) {
  const rows = (snapshot?.cards || []).flatMap(card => card.sources)
  return rows.some(row => row.automatic) &&
    rows.every(row => !row.indexOnly && (!row.automatic || ['完整', '零命中'].includes(row.status) && !row.unprocessed && !row.needsCheck))
}

export function coverageLines(snapshot) {
  if (!snapshot?.cards?.length) return ['本期没有可用的采集记录，覆盖范围以本版条目及引用材料为准。']
  return snapshot.cards.flatMap(card => card.sources.map(source => {
    const parts = [`${card.name || card.study} ${source.label}：${source.status}`]
    if (source.window) parts.push(`观察窗 ${source.window}`)
    if (source.lastCompleteThrough) parts.push(`完整覆盖至 ${source.lastCompleteThrough}`)
    else if (source.automatic || source.lastRunId) parts.push('尚未取得完整覆盖')
    if (source.gap) parts.push(`未覆盖时段 ${source.gap}`)
    if (source.hits != null && source.kind !== 'registry') parts.push(`命中 ${source.hits} 条`)
    if (source.indexOnly) parts.push(`${source.indexOnly} 项仅有索引`)
    if (source.unprocessed) parts.push(`${source.unprocessed} 条命中待处理`)
    if (source.note && !['完整'].includes(source.status)) parts.push(source.note)
    return parts.join('；')
  }))
}

export function coverageImpact(snapshot) {
  const limited = (snapshot?.cards || []).flatMap(card => card.sources
    .filter(source => source.indexOnly || source.unprocessed || source.needsCheck ||
      ((source.automatic || source.lastRunId) && !['完整', '零命中'].includes(source.status)))
    .map(source => `${card.name || card.study} ${source.label}（${source.status}）`))
  const manual = [...new Set((snapshot?.cards || []).flatMap(card => card.sources
    .filter(source => !source.automatic && !source.lastRunId).map(source => source.label)))]
  return [
    limited.length ? `以下来源覆盖不完整，相关范围内可能仍有未发现的材料：${limited.join('、')}。` : '',
    manual.length ? `${manual.join('、')}依靠人工导入，未导入的材料不在本期范围内。` : ''
  ].filter(Boolean).join('') || '本期必查来源均已完整覆盖。'
}

function nextDay(day) {
  return new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10)
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}
