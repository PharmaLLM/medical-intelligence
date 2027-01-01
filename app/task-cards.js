import { randomUUID } from 'node:crypto'
import { studies } from './replay.js'
import { selectTask } from './select-case.js'

export const presetCards = {
  NCT03574597: {
    question: selectTask.question,
    keywords: selectTask.keywords,
    populationRule: studies.NCT03574597.population,
    interventionRule: '每周皮下注射司美格鲁肽 2.4 mg',
    comparatorRule: '安慰剂；其他药物或剂量作背景',
    endpoints: ['心血管复合终点（MACE）', '肾脏复合终点'],
    synonyms: ['SELECT', 'semaglutide', '司美格鲁肽', 'NCT03574597'],
    priorityRules: { '肾脏复合终点': '周审', '心血管复合终点（MACE）': '优先复核' },
    replayFrom: '2024-05-01',
    replayThrough: '2024-05-31',
    knownPositives: ['PMID 38796653 肾脏结局分析'],
    knownNegatives: ['混合糖尿病人群且无法分离亚组'],
    openQuestions: ['肾脏复合终点各组分的事件数和区间'],
    populationQuery: '(obesity[tiab] OR overweight[tiab]) AND semaglutide[tiab]',
    trackingQuery: 'NCT03574597[si] OR NCT03574597[tiab] OR (SELECT[tiab] AND semaglutide[tiab])',
    questionTerms: ['kidney', 'renal', 'dialysis', 'eGFR']
  },
  NCT02296125: {
    question: studies.NCT02296125.question,
    keywords: 'FLAURA osimertinib overall survival',
    populationRule: studies.NCT02296125.population,
    interventionRule: '奥希替尼单药',
    comparatorRule: '吉非替尼或厄洛替尼；联合方案单列',
    endpoints: ['总生存期（OS）'],
    synonyms: ['FLAURA', 'osimertinib', '奥希替尼', 'NCT02296125', 'EGFR'],
    priorityRules: { '总生存期（OS）': '优先复核' },
    replayFrom: '2019-11-01',
    replayThrough: '2019-11-30',
    knownPositives: ['PMID 31751012 最终总生存期分析'],
    knownNegatives: ['FLAURA2 奥希替尼联合化疗研究'],
    openQuestions: ['等待最终总生存期结果'],
    populationQuery: '(NSCLC[tiab] OR "non-small-cell lung cancer"[tiab]) AND EGFR[tiab] AND osimertinib[tiab]',
    trackingQuery: 'NCT02296125[si] OR NCT02296125[tiab] OR (FLAURA[tiab] AND osimertinib[tiab])',
    questionTerms: ['"overall survival"', 'survival']
  }
}

export function initializeTaskCards(db) {
  const study = db.prepare('INSERT OR IGNORE INTO studies (study_id, data) VALUES (?, ?)')
  const card = db.prepare('INSERT OR IGNORE INTO task_cards (id, version, study_id, data) VALUES (?, 1, ?, ?)')
  for (const [id, value] of Object.entries(studies)) {
    study.run(id, JSON.stringify({ ...value, id }))
    card.run(id, id, JSON.stringify(presetCard(id, value)))
  }
  upgradePresetCards(db)
}

function presetCard(id, value) {
  const preset = presetCards[id] || {}
  return {
    domain: value.domain, question: preset.question || value.question,
    populationRule: preset.populationRule || value.population,
    interventionRule: preset.interventionRule || '', comparatorRule: preset.comparatorRule || '',
    endpoints: preset.endpoints || [], synonyms: preset.synonyms || [],
    keywords: preset.keywords || value.name,
    lookbackDays: 7, priorityRules: preset.priorityRules || {}, owner: 'admin', timezone: 'Asia/Shanghai',
    active: true, effectiveFrom: new Date().toISOString(),
    replayFrom: preset.replayFrom, replayThrough: preset.replayThrough,
    knownPositives: preset.knownPositives || [], knownNegatives: preset.knownNegatives || [],
    openQuestions: preset.openQuestions || [],
    populationQuery: preset.populationQuery || '', trackingQuery: preset.trackingQuery || '',
    questionTerms: preset.questionTerms || [], dateRule: 'indexed'
  }
}

function upgradePresetCards(db) {
  for (const id of Object.keys(presetCards)) {
    const current = getTaskCard(db, id)
    if (!current || current.version !== 1 || current.endpoints?.length) continue
    const next = { ...current, ...presetCard(id, studies[id]), active: current.active, owner: current.owner }
    delete next.id
    delete next.version
    delete next.study
    db.prepare('INSERT INTO task_cards (id, version, study_id, data) VALUES (?, ?, ?, ?)')
      .run(id, current.version + 1, id, JSON.stringify(next))
  }
}

export function listStudies(db) {
  return Object.fromEntries(db.prepare('SELECT study_id, data FROM studies ORDER BY study_id').all()
    .map(row => [row.study_id, JSON.parse(row.data)]))
}

export function getStudy(db, id) {
  const row = db.prepare('SELECT data FROM studies WHERE study_id = ?').get(id)
  return row && JSON.parse(row.data)
}

export function listTaskCards(db) {
  return db.prepare(`
    SELECT * FROM task_cards c WHERE version = (SELECT max(version) FROM task_cards WHERE id = c.id)
    ORDER BY study_id, id
  `).all().map(cardFromRow)
}

export function getTaskCard(db, id, version) {
  const row = version === undefined
    ? db.prepare('SELECT * FROM task_cards WHERE id = ? ORDER BY version DESC LIMIT 1').get(id)
    : db.prepare('SELECT * FROM task_cards WHERE id = ? AND version = ?').get(id, version)
  return row && cardFromRow(row)
}

export function cardTask({ id, version, ...card }, studyDetails) {
  return { ...card, taskCardId: id, taskCardVersion: version, studyDetails }
}

export function saveTaskCard(db, input, id = randomUUID(), currentVersion = 0) {
  return transaction(db, () => {
    const { study, card } = input
    if (study) db.prepare('INSERT OR IGNORE INTO studies (study_id, data) VALUES (?, ?)').run(card.study, JSON.stringify(study))
    db.prepare('INSERT INTO task_cards (id, version, study_id, data) VALUES (?, ?, ?, ?)')
      .run(id, currentVersion + 1, card.study, JSON.stringify(card))
    return getTaskCard(db, id)
  })
}

export function searchQueries(task, query, { boolean = true } = {}) {
  const primary = (query || task.keywords || '').trim()
  const latin = values => (values || []).filter(value => /[a-z]{3,}/i.test(value) && !/[\u4e00-\u9fff]/.test(value) && value !== task.study)
  const quote = value => /\s/.test(value) && !value.includes('"') ? `"${value}"` : value
  const synonyms = latin(task.synonyms)
  const terms = latin(task.questionTerms)
  let items
  if (boolean) {
    const tracking = task.trackingQuery || (task.study ? `${task.study}[si] OR ${task.study}[tiab]` : '')
    items = [
      { path: '研究追踪', query: tracking },
      { path: '未解问题', query: tracking && terms.length ? `(${tracking}) AND (${terms.map(quote).join(' OR ')})` : '' },
      { path: '人群与干预', query: task.populationQuery || '' },
      { path: '任务检索', query: primary },
      { path: '同义词', query: !task.populationQuery && synonyms.length ? synonyms.slice(0, 8).map(quote).join(' OR ') : '' }
    ]
  } else {
    items = [
      { path: '研究追踪', query: task.study },
      { path: '任务检索', query: primary },
      { path: '未解问题', query: terms.length ? `${task.study} ${terms[0].replaceAll('"', '')}` : '' },
      { path: '同义词', query: synonyms[0] }
    ]
  }
  const seen = new Set()
  return items.filter(item => {
    const key = (item.query || '').trim().toLowerCase()
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function cardFromRow(row) {
  return { ...JSON.parse(row.data), id: row.id, version: row.version, study: row.study_id }
}
