import { randomUUID } from 'node:crypto'
import { publishedResults } from './evidence.js'

export const followupKinds = ['材料待提取', '等待读出', '覆盖缺失', '候选证据缺口', '部分解决', '后续核对']
export const missStages = {
  search: '检索', screening: '筛选', linking: '关联', extraction: '抽取', comparison: '比较', review: '人审', out_of_scope: '来源范围外'
}

export function initializeRecords(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS baselines (
      id TEXT PRIMARY KEY, study TEXT NOT NULL, mode TEXT NOT NULL, data TEXT NOT NULL, withdrawn_at TEXT
    );
    CREATE TABLE IF NOT EXISTS followups (
      id TEXT PRIMARY KEY, study TEXT NOT NULL, data TEXT NOT NULL, closed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS identity_links (
      mode TEXT NOT NULL, study TEXT NOT NULL, pmid TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (mode, study, pmid)
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT, action TEXT NOT NULL, target TEXT, detail TEXT
    );
    CREATE TABLE IF NOT EXISTS pilot_records (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspace_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
}

export function getMeta(db, key) {
  return db.prepare('SELECT value FROM workspace_meta WHERE key = ?').get(key)?.value
}

export function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO workspace_meta (key, value) VALUES (?, ?)').run(key, value)
}

// Confirmed baselines
export function confirmBaseline(db, { study, mode, date, result, material, note, actor }) {
  const id = `baseline-${randomUUID()}`
  const sourceId = `${id}-source`
  const record = {
    id, study, mode, date, note, confirmedBy: actor?.name || '未署名', confirmedById: actor?.username,
    confirmedAt: new Date().toISOString(),
    after: { id, study, leading: '', interval: '', pValue: '', ...result, sources: [sourceId] },
    evidence: { [sourceId]: { ...material, date } }
  }
  db.prepare('INSERT INTO baselines (id, study, mode, data) VALUES (?, ?, ?, ?)').run(id, study, mode, JSON.stringify(record))
  audit(db, actor?.username, '确认基线', id, `${study} · ${result.endpoint}`)
  return record
}

export function listBaselines(db, mode) {
  return db.prepare('SELECT data FROM baselines WHERE withdrawn_at IS NULL AND (? IS NULL OR mode = ?) ORDER BY rowid')
    .all(mode ?? null, mode ?? null).map(row => JSON.parse(row.data))
}

export function withdrawBaseline(db, id, actor) {
  const changed = db.prepare('UPDATE baselines SET withdrawn_at = ? WHERE id = ? AND withdrawn_at IS NULL')
    .run(new Date().toISOString(), id).changes
  if (changed) audit(db, actor?.username, '撤回基线', id, '')
  return Boolean(changed)
}

export function effectiveResults(db, options) {
  const mode = options.origin === 'replay' ? 'replay' : 'live'
  const confirmed = listBaselines(db, mode).filter(item => item.study === options.study && item.date <= options.through)
  return [...publishedResults(db, options).filter(event => !event.disclosureKey), ...confirmed]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
}

// Cross-week follow-ups
export function addFollowup(db, input) {
  const id = input.id || randomUUID()
  const record = { ...input, id, createdAt: new Date().toISOString() }
  db.prepare('INSERT OR IGNORE INTO followups (id, study, data) VALUES (?, ?, ?)').run(id, input.study, JSON.stringify(record))
  return record
}

export function listFollowupTasks(db, { mode, includeClosed = false } = {}) {
  return db.prepare(`SELECT data, closed_at FROM followups ${includeClosed ? '' : 'WHERE closed_at IS NULL'} ORDER BY rowid DESC`).all()
    .map(row => ({ ...JSON.parse(row.data), closedAt: row.closed_at }))
    .filter(item => !mode || !item.mode || item.mode === mode)
}

export function updateFollowup(db, id, { close, note, owner, dueDate }, actor) {
  const row = db.prepare('SELECT data, closed_at FROM followups WHERE id = ?').get(id)
  if (!row || row.closed_at) return undefined
  const record = { ...JSON.parse(row.data), ...(owner && { owner }), ...(dueDate && { dueDate }) }
  const closedAt = close ? new Date().toISOString() : null
  if (close) Object.assign(record, { closedBy: actor?.name || '未署名', closeNote: note })
  db.prepare('UPDATE followups SET data = ?, closed_at = ? WHERE id = ?').run(JSON.stringify(record), closedAt, id)
  audit(db, actor?.username, close ? '关闭跟进' : '更新跟进', id, note || record.question)
  return { ...record, closedAt }
}

// Human-confirmed study identity for papers without an NCT in the abstract
export function identityLink(db, mode, study, pmid) {
  const row = db.prepare('SELECT data FROM identity_links WHERE mode = ? AND study = ? AND pmid = ?').get(mode, study, pmid)
  return row && JSON.parse(row.data)
}

export function saveIdentityLink(db, { mode, study, pmid, ...data }, actor) {
  const record = { ...data, confirmedBy: actor?.name || '未署名', confirmedAt: new Date().toISOString() }
  db.prepare('INSERT OR REPLACE INTO identity_links (mode, study, pmid, data) VALUES (?, ?, ?, ?)')
    .run(mode, study, pmid, JSON.stringify(record))
  audit(db, actor?.username, '确认研究身份', `PMID ${pmid}`, `${study} · ${data.note}`)
  return record
}

// Audit
export function audit(db, actor, action, target = '', detail = '') {
  db.prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), actor ?? null, action, String(target), String(detail || '').slice(0, 500))
}

export function auditTrail(db, limit = 200) {
  const labels = { approved: '复核接受', revised: '改写后接受', needs_evidence: '退回补检', excluded: '排除', withdrawn: '撤回待签发', reopened: '因勘误重开' }
  const rows = [
    ...db.prepare('SELECT at, actor, action, target, detail FROM audit_log ORDER BY id DESC LIMIT ?').all(limit),
    ...db.prepare(`SELECT r.event_id, r.data, json_extract(e.data, '$.title') AS title FROM reviews r
      LEFT JOIN events e ON e.id = r.event_id ORDER BY r.id DESC LIMIT ?`).all(limit).map(row => {
      const review = JSON.parse(row.data)
      const changes = (review.fieldChanges || []).map(change => `${change.label}：${change.previous || '未记录'} → ${change.value}`)
      return { at: review.at, actor: review.reviewer, action: labels[review.status] || review.status, target: row.title || row.event_id,
        detail: [review.reason, ...changes].join('；') }
    }),
    ...db.prepare(`SELECT id, json_extract(data, '$.at') AS at, json_extract(data, '$.signer') AS actor,
      json_array_length(json_extract(data, '$.items')) AS count FROM briefs ORDER BY id DESC LIMIT ?`).all(limit)
      .map(row => ({ at: row.at, actor: row.actor, action: '签发简报', target: `简报 #${row.id}`, detail: row.count ? `${row.count} 条` : '覆盖记录' })),
    ...db.prepare(`SELECT r.data, json_extract(e.data, '$.title') AS title FROM supplement_replies r
      LEFT JOIN events e ON e.id = r.event_id ORDER BY r.id DESC LIMIT ?`).all(limit).map(row => {
      const reply = JSON.parse(row.data)
      return { at: reply.at, actor: reply.analyst, action: '补检回复', target: row.title, detail: reply.reply }
    }),
    ...db.prepare('SELECT data FROM corrections ORDER BY rowid DESC LIMIT ?').all(limit).map(row => {
      const item = JSON.parse(row.data)
      return { at: item.at, actor: item.reportedBy, action: '登记勘误', target: item.material?.title, detail: item.note }
    })
  ]
  return rows.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit)
}

// Paired-week pilot evaluation
export function addPilotRecord(db, kind, data, actor) {
  const record = { ...data, id: randomUUID(), recordedBy: actor?.name || '未署名', recordedAt: new Date().toISOString() }
  db.prepare('INSERT INTO pilot_records (id, kind, data) VALUES (?, ?, ?)').run(record.id, kind, JSON.stringify(record))
  audit(db, actor?.username, '登记试点评估', record.week || record.title, record.title || record.domain)
  return record
}

export function deletePilotRecord(db, id, actor) {
  const changed = db.prepare('DELETE FROM pilot_records WHERE id = ?').run(id).changes
  if (changed) audit(db, actor?.username, '删除试点评估记录', id, '')
  return Boolean(changed)
}

export function pilotEvaluation(db, domain) {
  const rows = db.prepare('SELECT kind, data FROM pilot_records ORDER BY rowid').all()
    .map(row => ({ kind: row.kind, ...JSON.parse(row.data) })).filter(row => !domain || row.domain === domain)
  const weeks = rows.filter(row => row.kind === 'week')
  const events = rows.filter(row => row.kind === 'event')
  const misses = rows.filter(row => row.kind === 'miss')
  const sum = key => weeks.reduce((total, row) => total + (row[key] || 0), 0)
  const control = sum('controlMinutes')
  const assisted = sum('assistedMinutes')
  const ratio = count => ({ count, total: events.length, rate: events.length ? count / events.length : null })
  return {
    weeks, events, misses, stages: missStages,
    summary: {
      controlMinutes: control, assistedMinutes: assisted, savedMinutes: control - assisted,
      savedRate: control ? (control - assisted) / control : null,
      assistedRecall: ratio(events.filter(row => row.assistedReported).length),
      controlRecall: ratio(events.filter(row => row.controlReported).length),
      proactiveCatch: events.filter(isProactiveCatch).length,
      criticalMisses: sum('criticalMisses') + misses.filter(row => row.critical).length,
      factErrors: sum('factErrors'), unsupportedCitations: sum('unsupportedCitations'),
      discoveryFailures: misses.filter(row => row.failure === 'discovery').length,
      extractionFailures: misses.filter(row => row.failure === 'extraction').length
    }
  }
}

function isProactiveCatch(row) {
  return !row.controlReported && row.assistedReported && row.agentFirst
}

export function csv(rows) {
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n')
}

function csvCell(value) {
  let text = value == null ? '' : String(value)
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function evaluationCsv({ weeks, events, misses }) {
  const yes = value => value ? '是' : '否'
  return csv([
    ['表', '周编号', '领域', '事件或说明', '常规组分钟', '辅助组分钟', '关键漏报', '重大事实错误', '关键引用无支持',
      '常规组按时准确', '辅助组按时准确', 'Agent 首先提示', '主动补获', '失败类型', '最早偏差环节'],
    ...weeks.map(row => ['配对周', row.week, row.domain, row.note, row.controlMinutes, row.assistedMinutes,
      row.criticalMisses, row.factErrors, row.unsupportedCitations]),
    ...events.map(row => ['重要事件', row.week, row.domain, row.title, '', '', '', '', '',
      yes(row.controlReported), yes(row.assistedReported), yes(row.agentFirst), yes(isProactiveCatch(row))]),
    ...misses.map(row => ['漏检复盘', row.week, row.domain, [row.title, row.note].filter(Boolean).join('：'), '', '',
      row.critical ? 1 : 0, '', '', '', '', '', '', row.failure === 'discovery' ? '发现失败' : '抽取失败', missStages[row.stage]])
  ])
}
