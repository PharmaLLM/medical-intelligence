import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { initializeRuns } from './agent-store.js'
import { eventSourceIds } from './evidence.js'
import { replayRoleText } from './public/replay-role-text.js'
import { getStudy, getTaskCard, initializeTaskCards, listStudies, transaction } from './task-cards.js'
import { baseline, compareEvidence, disclosures, sources } from './replay.js'
import { coverageImpact, quietVerdict, coverageLines, coverageSnapshot } from './coverage.js'
import { actionText, alignmentText, briefTitle, comparisonKind, currentText, decisionText, followupText, priorText } from './public/narrative.js'
import { addFollowup, csv, initializeRecords, listBaselines, listFollowupTasks } from './workspace-records.js'

export const reviewLabels = {
  approved: '接受', revised: '改写后接受', needs_evidence: '退回补检', excluded: '排除'
}

export const feedbackReasons = {
  missing_source: '缺原文或脚注', numeric_error: '数字或单位有误', wrong_scope: '人群或终点口径不符',
  wrong_citation: '引用不支持断言', overstated: '结论措辞过强', other: '其他'
}

export function openWorkspace(path, { seedHistorical = true } = {}) {
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      review TEXT, brief_id INTEGER, version INTEGER NOT NULL DEFAULT 1,
      first_hit_at TEXT, first_surfaced_at TEXT, human_discovered_at TEXT,
      discovery_source TEXT NOT NULL DEFAULT 'unknown'
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY, event_id TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS briefs (
      id INTEGER PRIMARY KEY, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS supplement_tasks (
      event_id TEXT PRIMARY KEY REFERENCES events(id), data TEXT NOT NULL, closed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS supplement_replies (
      id INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES supplement_tasks(event_id), data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS corrections (
      id TEXT PRIMARY KEY, source_id TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS correction_targets (
      correction_id TEXT NOT NULL REFERENCES corrections(id),
      event_id TEXT NOT NULL REFERENCES events(id),
      brief_id INTEGER NOT NULL REFERENCES briefs(id),
      decision TEXT, review TEXT, replacement_id TEXT REFERENCES events(id),
      PRIMARY KEY (correction_id, event_id)
    );
    CREATE TABLE IF NOT EXISTS studies (study_id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS task_cards (
      id TEXT NOT NULL, version INTEGER NOT NULL, study_id TEXT NOT NULL REFERENCES studies(study_id),
      data TEXT NOT NULL, PRIMARY KEY (id, version)
    );
    CREATE TABLE IF NOT EXISTS work_logs (
      id INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id),
      step TEXT NOT NULL, role TEXT NOT NULL, actor TEXT, minutes REAL NOT NULL, at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_queue ON events(status, json_extract(data, '$.study'), json_extract(data, '$.date'));
    CREATE INDEX IF NOT EXISTS reviews_event ON reviews(event_id);
    CREATE INDEX IF NOT EXISTS supplement_replies_event ON supplement_replies(event_id);
  `)
  initializeRuns(db)
  initializeRecords(db)
  initializeTaskCards(db)
  for (const result of seedHistorical ? disclosures : []) {
    const previous = baseline.find(item => item.study === result.study)
    const comparison = compareEvidence(previous, result)
    insertEvent(db, comparison, { surfaced: false })
  }
  return db
}

export function recordReview(db, id, input) {
  return transaction(db, () => {
    const row = db.prepare('SELECT * FROM events WHERE id = ?').get(id)
    if (!row) return { error: '找不到该情报事件。' }
    if (row.version !== input.expectedVersion) return staleEvent()
    if (row.status === 'published') return { error: '该事件已经签发。' }

    const event = JSON.parse(row.data)
    const { status, reviewer, reviewerId, reason, reasonCode, assignment, conclusion } = input
    const accepted = ['approved', 'revised'].includes(status)
    const task = db.prepare('SELECT closed_at FROM supplement_tasks WHERE event_id = ?').get(id)
    if (event.indexOnly && (accepted || assignment)) {
      return { error: '当前只取得索引，补交获准的正文或摘要后再复核。' }
    }
    if (accepted && row.status === 'needs_evidence' && task && !task.closed_at) {
      return { error: '请先由补检负责人提交可复核的依据。' }
    }
    if (event.correction && status === 'approved') {
      return { error: '请通过「改写后接受」填写更正后的结论。' }
    }
    const fieldChanges = reviseEvidence(event, input.edits)
    if (!fieldChanges) return { error: '修订字段的依据须来自对应的上期或本期证据。' }
    if (input.boundary !== undefined) event.boundary = input.boundary
    const review = {
      status, reviewer, reviewerId, reason, reasonCode, assignment, fieldChanges, at: new Date().toISOString(),
      conclusion: status === 'approved' ? event.summary : conclusion
    }
    const data = JSON.stringify(review)
    db.prepare('UPDATE events SET status = ?, review = ?, data = ?, version = version + 1 WHERE id = ?')
      .run(status, data, JSON.stringify(event), id)
    db.prepare('INSERT INTO reviews (event_id, data) VALUES (?, ?)').run(id, data)
    if (assignment) {
      db.prepare(`
        INSERT INTO supplement_tasks (event_id, data) VALUES (?, ?)
        ON CONFLICT(event_id) DO UPDATE SET data = excluded.data, closed_at = NULL
      `).run(id, JSON.stringify({ ...assignment, assignedBy: reviewerId, assignedAt: review.at }))
    }
    if (accepted || status === 'excluded') {
      db.prepare('UPDATE supplement_tasks SET closed_at = ? WHERE event_id = ? AND closed_at IS NULL')
        .run(review.at, id)
    }
    logWork(db, id, 'review', 'reviewer', reviewerId, input.minutes, review.at)
    return { id, version: row.version + 1 }
  })
}

export function withdrawReview(db, id, { actor, reason, expectedVersion }) {
  return transaction(db, () => {
    const row = db.prepare('SELECT * FROM events WHERE id = ?').get(id)
    if (!row || !['approved', 'revised'].includes(row.status)) {
      return { error: '该事件当前无法撤回待签发。' }
    }
    if (row.version !== expectedVersion) return staleEvent()
    const previous = JSON.parse(row.review)
    if (actor.role !== 'reviewer' && actor.username !== previous.reviewerId) return { forbidden: true }
    const data = { status: 'withdrawn', reason, reviewer: actor.name, reviewerId: actor.username, at: new Date().toISOString() }
    db.prepare("UPDATE events SET status = 'pending', review = NULL, version = version + 1 WHERE id = ?").run(id)
    db.prepare('INSERT INTO reviews (event_id, data) VALUES (?, ?)').run(id, JSON.stringify(data))
    return { id, version: row.version + 1 }
  })
}

function staleEvent() {
  return { error: '该事件状态已被其他成员更新，请刷新后核对。' }
}

export function recordSupplement(db, id, { analyst, reply, checked, material, expectedVersion, minutes }) {
  return transaction(db, () => {
    const work = db.prepare(`
      SELECT e.*, t.data AS task, t.closed_at FROM events e JOIN supplement_tasks t ON t.event_id = e.id
      WHERE e.id = ?
    `).get(id)
    if (!work) return { error: '找不到待补检任务。' }
    if (JSON.parse(work.task).assignee !== analyst.username) return { forbidden: true }
    if (work.version !== expectedVersion) return staleEvent()
    if (work.closed_at || work.status !== 'needs_evidence') return { error: '此任务已送回复核。' }

    const event = JSON.parse(work.data)
    const existing = material && Object.entries(event.evidence ?? {})
      .find(([, source]) => JSON.stringify(source) === JSON.stringify(material))?.[0]
    const sourceId = material && (existing ?? `supplement-${randomUUID()}`)
    const record = { analyst: analyst.name, analystId: analyst.username, reply, checked, sourceId, at: new Date().toISOString() }
    if (sourceId) {
      if (!existing) event.evidence = { ...event.evidence, [sourceId]: material }
      event.after.sources = [...new Set([...event.after.sources, sourceId])]
      delete event.recheck
    }
    db.prepare('UPDATE events SET data = ?, status = ?, review = ?, version = version + 1 WHERE id = ?')
      .run(JSON.stringify(event), sourceId ? 'pending' : work.status, sourceId ? null : work.review, id)
    db.prepare('INSERT INTO supplement_replies (event_id, data) VALUES (?, ?)').run(id, JSON.stringify(record))
    logWork(db, id, 'supplement', 'analyst', analyst.username, minutes, record.at)
    return { id, sourceId, resubmitted: Boolean(sourceId), version: work.version + 1 }
  })
}

export function registerCorrection(db, sourceId, material, note, actor) {
  return transaction(db, () => {
    const active = db.prepare(`
      SELECT e.* FROM events e WHERE e.status IN ('pending', 'approved', 'revised', 'needs_evidence', 'published')
      AND NOT EXISTS (
        SELECT 1 FROM correction_targets t JOIN events r ON r.id = t.replacement_id
        WHERE t.event_id = e.id AND r.brief_id IS NOT NULL
      )
    `).all().map(row => ({ row, event: JSON.parse(row.data) }))
    const hits = active.filter(({ event }) => eventSourceIds(event).includes(sourceId) ||
      Object.hasOwn(event.sourceLineage ?? {}, sourceId))
    if (!hits.length) return { error: '请选择在途或已签发条目引用的来源。' }
    const id = randomUUID()
    const at = new Date().toISOString()
    const data = { material, note, reportedBy: actor.name, reporterId: actor.username, at,
      inFlight: hits.filter(({ row }) => row.brief_id === null).map(({ row }) => row.id) }
    db.prepare('INSERT INTO corrections (id, source_id, data) VALUES (?, ?, ?)').run(id, sourceId, JSON.stringify(data))
    const insert = db.prepare('INSERT INTO correction_targets (correction_id, event_id, brief_id) VALUES (?, ?, ?)')
    const update = db.prepare('UPDATE events SET data = ?, status = ?, review = ?, version = version + 1 WHERE id = ?')
    let targets = 0
    for (const { row, event } of hits) {
      if (row.brief_id !== null) {
        insert.run(id, row.id, row.brief_id)
        targets++
        continue
      }
      const reopen = ['approved', 'revised'].includes(row.status)
      event.evidence = { ...event.evidence, [id]: material }
      event.after.sources = [...event.after.sources, id]
      event.correctionNotices = [...(event.correctionNotices || []), { id, note, at }]
      delete event.recheck
      update.run(JSON.stringify(event), reopen ? 'pending' : row.status, reopen ? null : row.review, row.id)
      if (reopen) db.prepare('INSERT INTO reviews (event_id, data) VALUES (?, ?)')
        .run(event.id, JSON.stringify({ status: 'reopened', reason: note, reviewer: actor.name, reviewerId: actor.username, at }))
    }
    return { id, targets, inFlight: hits.length - targets }
  })
}

export function assessCorrection(db, correctionId, id, { decision, reason, actor }) {
  return transaction(db, () => {
    const target = db.prepare(`
      SELECT t.*, c.source_id, c.data, e.data AS original, e.review AS original_review
      FROM correction_targets t JOIN corrections c ON c.id = t.correction_id
      JOIN events e ON e.id = t.event_id
      WHERE t.correction_id = ? AND t.event_id = ?
    `).get(correctionId, id)
    if (!target || target.decision) return { error: '此条追溯记录已处理或不存在。' }

    const review = { reason, reviewer: actor.name, reviewerId: actor.username, at: new Date().toISOString() }
    const replacement = decision === 'affected' ? correctionEvent(target) : undefined
    if (replacement) insertEvent(db, replacement)
    db.prepare(`
      UPDATE correction_targets SET decision = ?, review = ?, replacement_id = ?
      WHERE correction_id = ? AND event_id = ?
    `).run(decision, JSON.stringify(review), replacement?.id ?? null, correctionId, id)
    return { id, replacementId: replacement?.id }
  })
}

export function publishBrief(db, input) {
  return transaction(db, () => {
    const events = input.items.map(({ id }) => getEvent(db, id))
    if (events.some((event, index) => !event || event.version !== input.items[index].version ||
        !['approved', 'revised'].includes(event.status))) {
      return { error: '签发条目发生变化，请刷新简报预览后重试。' }
    }
    const items = events.map(({ sources, ...item }) => item)
    const mode = input.mode || items.find(item => ['live', 'replay'].includes(item.origin))?.origin
    const studies = [...new Set(items.map(item => item.study))]
    const coverage = coverageSnapshot(db, { mode, supportedSources: input.supportedSources, studies: studies.length ? studies : undefined })
    const included = new Set(items.map(item => item.id))
    coverage.unresolved = coverage.unresolved.filter(item => !included.has(item.id))
    const followups = listFollowupTasks(db, { mode }).filter(item => !studies.length || studies.includes(item.study))
    const snapshot = {
      signer: input.signer, signerId: input.signerId, at: new Date().toISOString(), items,
      sources: Object.assign({}, ...events.map(item => item.sources)),
      studies: Object.fromEntries(items.map(item => [item.study, item.studyDetails || getStudy(db, item.study)])),
      coverage, followups, ...(input.decision && { decision: input.decision }),
      ...(!items.length && { coverageOnly: true, note: input.note || '', verdict: quietVerdict(coverage) })
    }
    const { lastInsertRowid: id } = db.prepare('INSERT INTO briefs (data) VALUES (?)').run(JSON.stringify(snapshot))
    const link = db.prepare("UPDATE events SET brief_id = ?, status = 'published', version = version + 1 WHERE id = ?")
    const minutes = input.minutes === undefined ? undefined : input.minutes / items.length
    for (const item of items) {
      link.run(id, item.id)
      logWork(db, item.id, 'publish', 'signer', input.signerId, minutes, snapshot.at)
      trackFollowup(db, item, id)
    }
    return { id }
  })
}

function trackFollowup(db, item, briefId) {
  const mode = item.origin === 'replay' || !item.origin ? 'replay' : 'live'
  const card = getTaskCard(db, item.taskCardId || item.study)
  if (comparisonKind(item) === 'matured') {
    for (const task of listFollowupTasks(db, { mode })) {
      if (task.study !== item.study || task.kind !== '等待读出') continue
      const { closedAt, ...record } = task
      db.prepare('UPDATE followups SET data = ? WHERE id = ?').run(JSON.stringify({
        ...record, suggestion: `简报 #${briefId} 已签发“${item.title}”，请确认是否关闭。` }), task.id)
    }
  }
  if (!item.task || item.correction || ['证据核对', '等待读出', '更正复核'].includes(item.taskKind)) return
  const kind = /组分|待提取/.test(item.taskKind || '') ? '材料待提取' : item.disclosureKey ? '等待读出' : '后续核对'
  addFollowup(db, {
    id: `event-${item.id}`, study: item.study, mode, kind, question: replayRoleText(item, item.task),
    owner: card?.owner || '', trigger: kind === '等待读出' ? '正式论文或后续披露公开时' : '下次周审前',
    eventId: item.id, briefId: Number(briefId), createdBy: '签发自动生成'
  })
}

export function getBrief(db, id) {
  const row = db.prepare('SELECT * FROM briefs WHERE id = ?').get(id)
  return row && briefFromRow(row, readCorrections(db, id))
}

export function briefMarkdown(brief) {
  const issued = formatBriefTime(brief.at)
  const coverage = brief.coverage ? coverageLines(brief.coverage) : ['覆盖范围以本版条目及引用材料为准。']
  const origins = { live: '在线采集', replay: '离线 MCP 演练', manual: '人工导入' }
  const lines = [
    `# 医学情报简报 #${brief.id}${brief.coverageOnly ? '（覆盖记录）' : ''}`, '',
    `签发人 ${brief.signer} ｜ ${issued}（北京时间）`, '',
    '## 覆盖', '',
    ...coverage.map(line => `- ${line}`), ''
  ]
  if (brief.coverage) lines.push(`对解读的影响：${coverageImpact(brief.coverage)}`, '')
  lines.push('## 需要决定的事项', '')
  if (brief.decision) lines.push(brief.decision, '')
  for (const item of brief.items) lines.push(`- ${decisionText(item, brief.studies[item.study])}`)
  if (!brief.items.length) {
    lines.push(brief.verdict || quietVerdict(brief.coverage))
    if (brief.note) lines.push('', `签发说明：${brief.note}`)
  }
  lines.push('')
  if (brief.coverage?.unresolved?.length) {
    const statuses = { pending: '待审', needs_evidence: '待补检', approved: '待签发', revised: '待签发' }
    lines.push('## 签发时的未决事项', '', ...brief.coverage.unresolved.map(item =>
      `- ${item.title}（${item.study}） · ${statuses[item.status]}`), '')
  }
  if (brief.items.length) lines.push('## 本期变化', '')
  for (const item of brief.items) {
    const study = brief.studies[item.study] || { name: item.study }
    lines.push(
      `### ${briefTitle(item, study)}`, '',
      `${item.study} ｜ ${item.type || ''} ｜ 披露日期 ${item.date} ｜ ${item.priority || '周审'}`, '',
      `**结论**　${replayRoleText(item, item.review.conclusion || item.summary)}`, ''
    )
    if (item.correction) lines.push(`更正自[简报 #${item.correction.briefId}](${item.correction.briefId}.md)：${item.correction.note}`, '')
    if (study.design || study.arms) lines.push(`**研究设计**　${[study.design, study.arms].filter(Boolean).join('；')}`, '')
    lines.push(
      `**上期依据与结论**　${priorText(item)}`, '',
      `**本次新增事实**　${currentText(item, study)}`, '',
      `**口径是否一致**　${alignmentText(item)}`, '',
      `**影响和不确定性**　${replayRoleText(item, item.boundary || '未记录。')}${item.materialScope ? ` 材料范围：${item.materialScope}。` : ''}`, '',
      `**建议动作**　${actionText(item)}`, ''
    )
    for (const change of item.review.fieldChanges || []) {
      lines.push(`- 字段修订　${change.label}：${change.previous || '未记录'} → ${change.value}`)
    }
    if (item.review.fieldChanges?.length) lines.push('')
    lines.push('**原文定位**', '')
    for (const id of eventSourceIds(item)) {
      const source = brief.sources[id]
      if (!source) continue
      const version = source.version && !source.provider ? ` · 版本 ${source.version}` : ''
      lines.push(`- ${source.type || '来源'}：[${source.title}](${source.url}) · ${source.location}${version}${source.identifier ? ` · ${source.identifier}` : ''}`)
    }
    lines.push('')
  }
  lines.push('## 未解问题', '')
  const open = brief.items.filter(item => item.task && !['证据核对', '等待读出'].includes(item.taskKind))
  for (const item of open) {
    const gaps = item.missingFields?.length ? `仍缺：${item.missingFields.join('、')}。` : ''
    lines.push(`- ${brief.studies[item.study]?.name || item.study}（${item.taskKind || '跟进'}）：${followupText(item)}${gaps}`)
  }
  for (const task of brief.followups || []) {
    lines.push(`- ${task.study}（${task.kind}，延续事项）：${task.question}${task.owner ? ` 跟进人 ${task.owner}。` : ''}${task.trigger ? `触发条件：${task.trigger}。` : ''}${task.dueDate ? `期限 ${task.dueDate}。` : ''}`)
  }
  if (!open.length && !brief.followups?.length) lines.push('本期没有登记未解问题。')
  lines.push('', '## 签发', '')
  for (const item of brief.items) {
    lines.push(`- ${item.title}：${item.review.reviewer} · ${reviewLabels[item.review.status]} · ${replayRoleText(item, item.review.reason)}${item.review.at ? `（${formatBriefTime(item.review.at)}）` : ''}`)
  }
  lines.push(`- ${brief.signer} 于 ${issued} 签发第 ${brief.id} 版。文中数字均取自已复核的结果。`)
  if (brief.items.length) {
    lines.push('', '## 附录：原始数据与取得通道', '')
    const cell = value => String(value || '—').replaceAll('|', '\\|').replace(/\s*\n\s*/g, ' ')
    lines.push('| 条目 | 位置 | 终点 | 阶段 | 效应量 | 区间 | P 值 | 结果 |', '|---|---|---|---|---|---|---|---|')
    for (const item of brief.items) {
      for (const [label, side] of [['上期', item.before], ['本期', item.after]]) {
        lines.push(`| ${[item.title, label, side.endpoint, side.stage, side.leading, side.interval, side.pValue, side.result].map(cell).join(' | ')} |`)
      }
    }
    lines.push('')
    for (const item of brief.items) {
      lines.push(`- ${item.title} · 取得方式　${origins[item.origin] || '历史案例'} · 事件 ${item.id}`)
      for (const id of eventSourceIds(item)) {
        const source = brief.sources[id]
        if (source?.provider) lines.push(`  - ${source.identifier || source.title} · ${source.location} · ${source.provider} / ${source.tool}${source.version ? ` · 版本 ${source.version}` : ''}`)
      }
    }
  }
  if (brief.corrections?.some(target => target.decision !== 'unaffected')) {
    lines.push('', '## 签发后的更正追踪', '')
    for (const target of brief.corrections.filter(target => target.decision !== 'unaffected')) {
      const outcome = target.replacementBriefId
        ? `[更正简报 #${target.replacementBriefId}](${target.replacementBriefId}.md)`
        : target.decision === 'affected' ? '已确认受影响，等待更正签发' : '待医学核对'
      lines.push(`- ${target.title} · ${outcome} · [勘误出处](${target.material.url})`)
    }
  }
  return lines.join('\n')
}

function formatBriefTime(value) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'long', timeStyle: 'short'
  }).format(new Date(value))
}

function reviseEvidence(event, edits = []) {
  const changes = []
  for (const edit of edits) {
    const result = event[edit.side]
    if (!result.sources.includes(edit.sourceId)) return undefined
    const previous = result[edit.field]
    if (previous !== edit.value) {
      result[edit.field] = edit.value
      changes.push({ ...edit, previous })
    }
  }
  return changes
}

function correctionEvent(target) {
  const { recheck, ...original } = JSON.parse(target.original)
  const { material, note } = JSON.parse(target.data)
  const id = `correction-${randomUUID()}`
  const sourceId = `${id}-source`
  const lineage = original.sourceLineage ?? {}
  const priorSource = lineage[target.source_id] ?? target.source_id
  const sourceLineage = Object.fromEntries(Object.entries(lineage)
    .map(([key, value]) => [key, value === priorSource ? sourceId : value]))
  sourceLineage[priorSource] = sourceId
  const before = replaceSource(original.before, priorSource, sourceId)
  const after = { ...replaceSource(original.after, priorSource, sourceId), id }
  const evidence = Object.fromEntries(eventSourceIds({ before, after }).map(key => [
    key, key === sourceId ? material : original.evidence?.[key] ?? sources[key]
  ]))
  return {
    ...original, id, before, after, evidence, sourceLineage,
    title: original.correction ? original.title : `更正 · ${original.title}`,
    type: '证据更正', relation: '已签发版本的更正',
    summary: JSON.parse(target.original_review).conclusion, task: '核对勘误涉及的字段、引用及结论后重新签发。',
    taskKind: '更正复核',
    correction: { id: target.correction_id, eventId: original.id, briefId: target.brief_id, sourceId, note }
  }
}

function replaceSource(result, previous, current) {
  return { ...result, sources: result.sources.map(id => id === previous ? current : id) }
}

function readCorrections(db, briefId, correctionId) {
  const targets = db.prepare(`
    SELECT t.*, r.brief_id AS replacement_brief_id, json_extract(e.data, '$.title') AS title
    FROM correction_targets t JOIN events e ON e.id = t.event_id
    LEFT JOIN events r ON r.id = t.replacement_id
    WHERE (? IS NULL OR t.brief_id = ?) AND (? IS NULL OR t.correction_id = ?)
    ORDER BY t.brief_id DESC, t.event_id
  `).all(briefId ?? null, briefId ?? null, correctionId ?? null, correctionId ?? null)
  const matches = db.prepare(`
    SELECT * FROM corrections c WHERE (? IS NULL OR c.id = ?) AND (? IS NULL OR EXISTS (
      SELECT 1 FROM correction_targets t WHERE t.correction_id = c.id AND t.brief_id = ?
    )) ORDER BY rowid DESC
  `).all(correctionId ?? null, correctionId ?? null, briefId ?? null, briefId ?? null)
  return matches.map(row => ({
    id: row.id, sourceId: row.source_id, ...JSON.parse(row.data),
    targets: targets.filter(target => target.correction_id === row.id).map(target => ({
      eventId: target.event_id, briefId: target.brief_id, title: target.title,
      decision: target.decision, review: JSON.parse(target.review),
      replacementId: target.replacement_id, replacementBriefId: target.replacement_brief_id
    }))
  }))
}

function briefFromRow(row, corrections = []) {
  const notices = corrections.flatMap(({ id, material, targets }) => targets.filter(target => target.briefId === row.id)
    .map(target => ({ correctionId: id, material, ...target })))
  return { id: row.id, ...JSON.parse(row.data), corrections: notices }
}

export function insertEvent(db, event, {
  status = 'pending', firstHitAt = null, humanDiscoveredAt = null,
  discoverySource = 'unknown', minutes, actor, surfaced = true
} = {}) {
  const at = new Date().toISOString()
  const result = db.prepare(`
    INSERT OR IGNORE INTO events (
      id, data, status, first_hit_at, first_surfaced_at, human_discovered_at, discovery_source
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(event.id, JSON.stringify(event), status, firstHitAt, surfaced ? at : null, humanDiscoveredAt, discoverySource)
  if (result.changes) logWork(db, event.id, 'import', 'analyst', actor, minutes, at)
  return result
}

export function logWork(db, id, step, role, actor, minutes, at = new Date().toISOString()) {
  if (minutes !== undefined) db.prepare('INSERT INTO work_logs (event_id, step, role, actor, minutes, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, step, role, actor ?? null, minutes, at)
}

export function getEvent(db, id) {
  const row = db.prepare('SELECT * FROM events WHERE id = ?').get(id)
  if (!row) return undefined
  const event = JSON.parse(row.data)
  const task = db.prepare('SELECT * FROM supplement_tasks WHERE event_id = ?').get(id)
  const included = { ...sources, ...event.evidence }
  return {
    ...event, status: row.status, review: JSON.parse(row.review), briefId: row.brief_id, version: row.version,
    materialPublishedAt: event.date, firstHitAt: row.first_hit_at, firstSurfacedAt: row.first_surfaced_at,
    humanDiscoveredAt: row.human_discovered_at, discoverySource: row.discovery_source,
    sources: Object.fromEntries(eventSourceIds(event).map(key => [key, included[key]])),
    history: db.prepare('SELECT data FROM reviews WHERE event_id = ? ORDER BY id DESC').all(id).map(row => JSON.parse(row.data)),
    supplement: task && { ...JSON.parse(task.data), closedAt: task.closed_at },
    supplementReplies: db.prepare('SELECT data FROM supplement_replies WHERE event_id = ? ORDER BY id DESC').all(id)
      .map(row => JSON.parse(row.data))
  }
}

export function workspaceSummary(db) {
  const counts = Object.fromEntries(db.prepare('SELECT status, count(*) AS count FROM events GROUP BY status').all()
    .map(row => [row.status, row.count]))
  const feedback = groupedReasons(db.prepare(`
    SELECT json_extract(data, '$.reasonCode') AS code, count(*) AS count FROM reviews GROUP BY code
  `).all())
  return { counts, feedback, studies: listStudies(db) }
}

export function listEvents(db, { page, limit, status, domain, assignee }) {
  const clauses = []
  const values = []
  if (status === 'ready') clauses.push("e.status IN ('approved', 'revised')")
  else if (status) {
    clauses.push('e.status = ?')
    values.push(status)
  }
  if (domain) {
    clauses.push("json_extract(s.data, '$.domain') = ?")
    values.push(domain)
  }
  if (assignee) {
    clauses.push("t.closed_at IS NULL AND json_extract(t.data, '$.assignee') = ?")
    values.push(assignee)
  }
  const query = `FROM events e JOIN studies s ON s.study_id = json_extract(e.data, '$.study')
    LEFT JOIN supplement_tasks t ON t.event_id = e.id ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''}`
  const total = db.prepare(`SELECT count(*) AS count ${query}`).get(...values).count
  const rows = db.prepare(`
    SELECT e.id, e.status, e.version, e.brief_id AS briefId,
      json_extract(e.data, '$.title') AS title, json_extract(e.data, '$.study') AS study,
      json_extract(e.data, '$.date') AS date, json_extract(e.data, '$.origin') AS origin,
      json_extract(e.data, '$.priority') AS priority, json_extract(e.data, '$.priorityReason') AS priorityReason,
      json_extract(e.data, '$.type') AS type, json_array_length(e.data, '$.related') AS relatedCount,
      json_array_length(e.data, '$.correctionNotices') AS notices, t.data AS supplement, t.closed_at AS closedAt
    ${query}
    ORDER BY CASE json_extract(e.data, '$.priority') WHEN '当日核实' THEN 0 WHEN '优先复核' THEN 1 ELSE 2 END,
      COALESCE(CASE WHEN t.closed_at IS NULL THEN json_extract(t.data, '$.dueDate') END, '9999-12-31'),
      date DESC, e.id
    LIMIT ? OFFSET ?
  `).all(...values, limit, (page - 1) * limit).map(({ supplement, closedAt, priorityReason, type, relatedCount, notices, ...row }) => ({
    ...row, supplement: supplement ? { ...JSON.parse(supplement), closedAt } : undefined,
    ...(type && { type }), ...(priorityReason && { priorityReason }), ...(relatedCount && { relatedCount }),
    ...(notices && { escalated: true })
  }))
  return { items: rows, total, page, limit }
}

export function listBriefs(db, { page, limit }) {
  const items = db.prepare(`
    SELECT id, json_extract(data, '$.at') AS at, json_extract(data, '$.signer') AS signer,
      json_array_length(json_extract(data, '$.items')) AS itemCount
    FROM briefs ORDER BY id DESC LIMIT ? OFFSET ?
  `).all(limit, (page - 1) * limit)
  return { items, page, limit, total: db.prepare('SELECT count(*) AS count FROM briefs').get().count }
}

export function listCorrections(db, { page, limit }) {
  const items = db.prepare(`
    SELECT c.id, json_extract(c.data, '$.at') AS at, json_extract(c.data, '$.material.title') AS title,
      (SELECT count(*) FROM correction_targets t WHERE t.correction_id = c.id) AS targetCount
    FROM corrections c ORDER BY c.rowid DESC LIMIT ? OFFSET ?
  `).all(limit, (page - 1) * limit)
  return { items, page, limit, total: db.prepare('SELECT count(*) AS count FROM corrections').get().count }
}

export function getCorrection(db, id) {
  const correction = readCorrections(db, undefined, id)[0]
  if (!correction) return undefined
  return { ...correction, source: sources[correction.sourceId] ?? storedSource(db, correction.sourceId) }
}

function storedSource(db, id) {
  const row = db.prepare(`
    SELECT src.value AS source FROM events e, json_each(e.data, '$.evidence') src WHERE src.key = ? LIMIT 1
  `).get(id)
  return row && JSON.parse(row.source)
}

export function listEvidence(db, pagination, { mode } = {}) {
  const { items, ...page } = listBriefs(db, pagination)
  const briefs = items.map(item => getBrief(db, item.id))
  const first = pagination.page === 1
  const seeded = first && (mode === 'replay' || (!mode && db.prepare('SELECT 1 FROM events WHERE id = ?').get(disclosures[0].id)))
  const seed = seeded ? baseline.map(item => ({ ...item, baseline: true, date: sources[item.sources[0]]?.date })) : []
  const confirmed = first ? listBaselines(db, mode) : []
  const visible = event => !mode || (mode === 'replay') === (event.origin === 'replay' || !event.origin) || event.origin === 'manual'
  const published = briefs.flatMap(brief => brief.items.filter(visible).map(event => ({
    ...event.after, briefId: brief.id, conclusion: event.review.conclusion, date: event.date, type: event.type,
    corrections: brief.corrections.filter(target => target.eventId === event.id)
  })))
  return {
    ...page,
    sources: Object.assign({}, seeded ? sources : {}, ...confirmed.map(item => item.evidence), ...briefs.map(brief => brief.sources)),
    items: [...seed, ...confirmed.map(item => ({ ...item.after, confirmed: true, date: item.date, confirmedBy: item.confirmedBy,
      confirmedAt: item.confirmedAt, conclusion: item.note })), ...published],
    followups: first ? listFollowups(db, mode) : [],
    tasks: first ? listFollowupTasks(db, { mode, includeClosed: true }).slice(0, 100) : [],
    timeline: first ? studyTimeline(db, { mode }) : []
  }
}

export function studyTimeline(db, { mode, study } = {}) {
  const rows = db.prepare(`
    SELECT id, status, brief_id AS briefId, json_extract(data, '$.study') AS study, json_extract(data, '$.title') AS title,
      json_extract(data, '$.date') AS date, json_extract(data, '$.type') AS type, json_extract(data, '$.origin') AS origin,
      json_extract(data, '$.after.endpoint') AS endpoint
    FROM events WHERE status <> 'excluded' AND (? IS NULL OR json_extract(data, '$.study') = ?)
    ORDER BY date, id LIMIT 500
  `).all(study ?? null, study ?? null).filter(row => !mode || row.origin === 'manual' ||
    (mode === 'replay') === (row.origin === 'replay' || !row.origin))
  const seeded = mode === 'replay' || (!mode && db.prepare('SELECT 1 FROM events WHERE id = ?').get(disclosures[0].id))
  const history = seeded ? baseline.filter(item => !study || item.study === study).flatMap(item => item.sources
    .filter(id => sources[id]?.date).map(id => ({
      study: item.study, title: sources[id].title, date: sources[id].date, type: sources[id].type,
      endpoint: item.endpoint, status: 'baseline', url: sources[id].url
    }))) : []
  const confirmed = listBaselines(db, mode).filter(item => !study || item.study === study).map(item => ({
    study: item.study, title: item.after.endpoint, date: item.date, type: '已确认基线', endpoint: item.after.endpoint,
    status: 'baseline', url: item.evidence[item.after.sources[0]]?.url
  }))
  return [...history, ...confirmed, ...rows.map(row => ({ ...row }))].sort((a, b) => String(a.date).localeCompare(String(b.date)))
}

export function listFollowups(db, mode) {
  return db.prepare(`
    SELECT e.id, e.status, json_extract(e.data, '$.study') AS study, json_extract(e.data, '$.title') AS title,
      json_extract(e.data, '$.task') AS task, json_extract(e.data, '$.taskKind') AS taskKind,
      json_extract(e.data, '$.origin') AS origin,
      json_extract(t.data, '$.dueDate') AS dueDate, json_extract(t.data, '$.assigneeName') AS assigneeName
    FROM events e LEFT JOIN supplement_tasks t ON t.event_id = e.id AND t.closed_at IS NULL
    WHERE e.status IN ('pending', 'needs_evidence', 'approved', 'revised')
    ORDER BY COALESCE(json_extract(t.data, '$.dueDate'), '9999-12-31'), e.id LIMIT 100
  `).all().filter(row => !mode || row.origin === 'manual' || (mode === 'replay') === (row.origin === 'replay' || !row.origin))
}

export function ownerSnapshot(db, mode) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  const pending = listEvents(db, { page: 1, limit: 50, status: 'pending' })
  const ready = listEvents(db, { page: 1, limit: 50, status: 'ready' })
  const waiting = listEvents(db, { page: 1, limit: 50, status: 'needs_evidence' })
  const overdue = db.prepare(`
    SELECT e.id, json_extract(e.data, '$.title') AS title, json_extract(t.data, '$.dueDate') AS dueDate,
      json_extract(t.data, '$.assigneeName') AS assigneeName
    FROM events e JOIN supplement_tasks t ON t.event_id = e.id
    WHERE e.status = 'needs_evidence' AND t.closed_at IS NULL AND json_extract(t.data, '$.dueDate') < ?
  `).all(today)
  const failed = db.prepare(`
    SELECT id, status, created_at AS createdAt, json_extract(data, '$.note') AS note, json_extract(data, '$.task.study') AS study
    FROM agent_runs WHERE (status = 'failed' OR json_extract(data, '$.coverage') IN ('failed', 'partial'))
      AND (? IS NULL OR json_extract(data, '$.mode') = ?) ORDER BY created_at DESC LIMIT 10
  `).all(mode ?? null, mode ?? null)
  const tasks = listFollowupTasks(db, { mode })
  return {
    pending, ready, waiting, overdue, failed, tasks,
    overdueTasks: tasks.filter(task => task.dueDate && task.dueDate < today)
  }
}

export function pilotMetrics(db, { from, through, domain, excludeReplay = false }) {
  const range = `JOIN studies s ON s.study_id = json_extract(e.data, '$.study')
    WHERE (? IS NULL OR json_extract(s.data, '$.domain') = ?)
      AND (? = 0 OR COALESCE(json_extract(e.data, '$.origin'), 'historical') NOT IN ('replay', 'historical'))`
  const params = [domain, domain, excludeReplay ? 1 : 0, from, through]
  const events = db.prepare(`
    SELECT e.id, json_extract(e.data, '$.title') AS title, json_extract(s.data, '$.domain') AS domain,
      json_extract(e.data, '$.date') AS materialPublishedAt, e.first_hit_at AS firstHitAt, e.first_surfaced_at AS firstSurfacedAt,
      e.human_discovered_at AS humanDiscoveredAt, e.discovery_source AS discoverySource,
      json_extract(e.data, '$.study') AS study, json_extract(e.data, '$.type') AS type,
      json_extract(e.data, '$.priority') AS priority, json_extract(e.data, '$.origin') AS origin,
      json_extract(e.data, '$.after.sources') AS sourceIds,
      json_extract(e.data, '$.evidence') AS materials,
      (SELECT json_extract(data, '$.at') FROM briefs WHERE id = e.brief_id) AS publishedAt
    FROM events e ${range} AND substr(COALESCE(e.first_surfaced_at, json_extract(e.data, '$.date')), 1, 10) BETWEEN ? AND ?
    ORDER BY e.first_surfaced_at, e.id
  `).all(...params).map(({ sourceIds, materials, ...event }) => {
    const ids = JSON.parse(sourceIds) || []
    const evidence = JSON.parse(materials) || {}
    return {
      ...event, sourceIds: ids, sourceLinks: ids.map(id => evidence[id]?.url ?? sources[id]?.url).filter(Boolean),
      agentFirst: { agent_proactive: true, human_first: false, unknown: null }[event.discoverySource]
    }
  })
  const work = db.prepare(`
    SELECT w.step, w.role, sum(w.minutes) AS minutes, count(*) AS entries
    FROM work_logs w JOIN events e ON e.id = w.event_id ${range}
      AND substr(w.at, 1, 10) BETWEEN ? AND ? GROUP BY w.step, w.role
  `).all(...params)
  const rework = db.prepare(`
    SELECT json_extract(r.data, '$.reasonCode') AS code, count(*) AS count
    FROM reviews r JOIN events e ON e.id = r.event_id ${range}
      AND substr(json_extract(r.data, '$.at'), 1, 10) BETWEEN ? AND ? GROUP BY code
  `).all(...params)
  const openCorrections = db.prepare(`
    SELECT t.correction_id AS correctionId, t.brief_id AS briefId, t.decision, json_extract(e.data, '$.title') AS title
    FROM correction_targets t JOIN events e ON e.id = t.event_id LEFT JOIN events r ON r.id = t.replacement_id
    WHERE t.decision IS NULL OR (t.decision = 'affected' AND r.brief_id IS NULL)
  `).all()
  const runs = db.prepare(`
    SELECT json_extract(data, '$.mode') AS mode, status, count(*) AS count FROM agent_runs
    WHERE substr(created_at, 1, 10) BETWEEN ? AND ? AND (? = 0 OR json_extract(data, '$.mode') <> 'replay')
    GROUP BY mode, status
  `).all(from, through, excludeReplay ? 1 : 0)
  return {
    from, through, domain, eventCount: events.length, openCorrections, runs,
    totalMinutes: work.reduce((sum, row) => sum + row.minutes, 0),
    proactiveCount: events.filter(event => event.discoverySource === 'agent_proactive').length,
    humanFirstCount: events.filter(event => event.discoverySource === 'human_first').length,
    work, rework: groupedReasons(rework), events,
    replayCount: events.filter(event => event.origin === 'replay').length
  }
}

export function pilotCsv(metrics) {
  const header = [['id', '事件编号'], ['study', '研究'], ['title', '标题'], ['domain', '领域'], ['origin', '来源模式'],
    ['type', '类型'], ['priority', '优先级'], ['discoverySource', '发现来源'], ['agentFirst', 'Agent 首先提示'],
    ['materialPublishedAt', '材料公开日'], ['firstHitAt', '首次命中'], ['firstSurfacedAt', '首次提示'],
    ['humanDiscoveredAt', '人工发现'], ['publishedAt', '签发时间']]
  const origin = { live: '在线', replay: '演练', manual: '人工导入' }
  const value = (event, key) => key === 'agentFirst' ? (event.agentFirst == null ? '待确认' : event.agentFirst ? '是' : '否')
    : key === 'origin' ? origin[event.origin] || '历史案例' : event[key]
  return csv([
    [...header.map(([, label]) => label), '来源链接'],
    ...metrics.events.map(event => [...header.map(([key]) => value(event, key)), event.sourceLinks.join(' ')]),
    [],
    ['环节', '角色', '累计分钟', '记录数'],
    ...metrics.work.map(row => [row.step, row.role, row.minutes, row.entries]),
    [],
    ['复核原因', '次数'],
    ...Object.entries(metrics.rework).map(([code, count]) => [feedbackReasons[code] || code, count])
  ])
}

function groupedReasons(rows) {
  return { ...Object.fromEntries(Object.keys(feedbackReasons).map(code => [code, 0])),
    ...Object.fromEntries(rows.filter(row => row.code).map(row => [row.code, row.count])) }
}
