import { createHash } from 'node:crypto'
import { citedResultEvidence, comparable } from './evidence.js'
import { effectiveResults, identityLink } from './workspace-records.js'
import { baseline } from './replay.js'
import { insertEvent } from './store.js'
import { getStudy, transaction } from './task-cards.js'

const text = { type: 'string', minLength: 1, maxLength: 1200 }
const number = { type: 'string', pattern: '^-?\\d+(?:\\.\\d+)?%?$' }
const count = { type: ['integer', 'null'], minimum: 0 }
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false
})

export const candidateSchema = object({
  pmid: { type: 'string', pattern: '^\\d{1,12}$' },
  analysis: text, endpoint: text, stage: text, analysisSet: text, timepoint: text, measureVersion: text, endpointSummary: text, safety: text,
  arms: {
    type: 'array', minItems: 1, maxItems: 8,
    items: object({ name: text, n: count, N: count, value: nullable(number), unit: text }, ['name'])
  },
  effect: nullable(object({
    type: { enum: ['HR', 'OR', 'RR', 'RD', 'MD'] }, estimate: number, ciLevel: number, lower: number, upper: number
  }, ['type', 'estimate'])),
  p: nullable(object({
    operator: { enum: ['=', '<', '>', '≤', '≥', '<=', '>='] }, value: number,
    adjustedForMultiplicity: { type: ['boolean', 'null'] }
  }, ['operator', 'value'])),
  fieldCitations: { type: 'object', minProperties: 2, maxProperties: 40,
    additionalProperties: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,120}$' } },
  boundary: text, openQuestion: text,
  missingFields: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 300 } }
}, ['analysis', 'endpoint', 'stage', 'analysisSet', 'arms', 'fieldCitations', 'boundary'])

export function saveCandidate(db, run, args, calls) {
  if (run.followup) return saveFollowup(db, run, args)
  const article = calls.find(call => call.operation === 'article' && call.result?.data?.pmid === args.pmid)
  const trial = calls.find(call => call.operation === 'trial' && call.result?.data?.nct === run.task.study)
  if (!article || !trial) return failure('候选结论需要本轮已读取的论文和试验登记。')
  const { data, provider, tool } = article.result
  const linked = data.sections.some(section => new RegExp(`\\b${run.task.study}\\b`, 'i').test(section.text))
  const confirmed = linked ? undefined : identityLink(db, run.mode, run.task.study, data.pmid)
  if (!linked && !confirmed) {
    return { ...failure('论文片段未能验证登记号，请补查研究身份。'), code: 'identity', pmid: data.pmid }
  }
  const checked = checkCitations(args, data.sections)
  if (checked.error) return checked
  const version = createHash('sha256').update(JSON.stringify(data.sections)).digest('hex').slice(0, 12)
  const scope = createHash('sha256').update(JSON.stringify([
    run.task.study, args.endpoint, args.stage, args.analysisSet, args.timepoint, args.measureVersion
  ])).digest('hex').slice(0, 12)
  const id = `agent-${run.mode}-${args.pmid}-${version}-${scope}`
  const evidence = Object.fromEntries(checked.sections.map(section => [`${id}-${section.id}`, {
    type: '期刊论文', identifier: `PMID ${data.pmid}`, title: data.title, date: data.date,
    location: section.location, text: section.text,
    url: `https://pubmed.ncbi.nlm.nih.gov/${data.pmid}/#${section.anchor}`, provider, tool, version
  }]))
  const registry = trial.result.data
  evidence[`${id}-registry`] = {
    type: '试验登记', identifier: registry.nct, title: registry.title, location: '登记记录 · 研究设计及入组',
    text: [registry.design, registry.population, registry.arms, registry.version].join(' '),
    url: `https://clinicaltrials.gov/study/${registry.nct}`, provider: trial.result.provider, tool: trial.result.tool,
    version: registry.version
  }
  if (confirmed) {
    evidence[`${id}-identity`] = { type: '研究身份确认', identifier: `PMID ${data.pmid} → ${run.task.study}`,
      title: `人工确认研究身份（${confirmed.confirmedBy}）`, location: confirmed.location, text: confirmed.note,
      url: confirmed.url, version: confirmed.confirmedAt.slice(0, 10) }
  }
  const study = run.task.studyDetails ?? getStudy(db, run.task.study)
  const after = { id, study: run.task.study, ...resultFromCandidate(args, Object.keys(evidence)) }
  const prior = effectiveResults(db, { study: run.task.study, origin: run.mode, through: data.date, excluding: id })
  const demo = run.mode === 'replay' ? baseline.find(item => item.study === run.task.study) : undefined
  const match = prior.find(event => comparable(event.after, after))
  const reference = match ?? prior.find(event => event.after.endpoint === after.endpoint) ?? prior[0]
  const establishing = run.mode === 'live' && !reference && !demo
  const before = reference?.after ?? demo ?? {
    endpoint: '既有结果', stage: '', leading: establishing ? '建立基线' : '暂无适用基线', interval: '', pValue: '', result: '', scope: '', sources: []
  }
  const sameEndpoint = before.endpoint === after.endpoint
  const relation = establishing ? '建立基线'
    : match ? (before.stage === after.stage ? '同一终点的新材料版本' : '同一终点的后续分析')
    : sameEndpoint && before.timepoint !== after.timepoint ? '同一终点的不同观察窗'
      : sameEndpoint && before.measureVersion !== after.measureVersion ? '同一终点的不同量表版本'
        : sameEndpoint && before.analysisSet && before.analysisSet !== after.analysisSet ? '同一终点的不同分析集'
        : sameEndpoint ? '同一终点的后续分析'
          : before.sources.length ? '同一研究的不同终点' : '首次记录'
  const background = !match && before.sources.length && relation !== '同一终点的后续分析'
  const live = run.mode === 'live'
  const conflict = live && Boolean(match) && before.stage === after.stage &&
    ['leading', 'interval', 'result'].some(field => before[field] && after[field] && before[field] !== after[field])
  const matured = /期中|interim/i.test(before.stage || '') && /最终|final/i.test(after.stage || '')
  const gaps = live ? missingFields(args) : []
  const hit = calls.find(call => call.operation === 'search' && call.result?.data?.records.some(row => row.pmid === args.pmid))
  const ruled = run.task.priorityRules && Object.hasOwn(run.task.priorityRules, args.endpoint)
  const related = db.prepare(`SELECT id, json_extract(data, '$.title') AS title, json_extract(data, '$.type') AS type,
      json_extract(data, '$.date') AS date FROM events
    WHERE json_extract(data, '$.study') = ? AND status <> 'excluded'
      AND (json_extract(data, '$.disclosureKey') LIKE 'meeting:%' OR json_extract(data, '$.disclosureKey') LIKE 'competitor:%')
      AND (COALESCE(json_extract(data, '$.origin'), '') = 'replay') = ?
      AND julianday(?) - julianday(json_extract(data, '$.date')) BETWEEN 0 AND 120
    ORDER BY date DESC LIMIT 5`).all(run.task.study, Number(run.mode === 'replay'), data.date).map(row => ({ ...row }))
  const event = {
    id, study: run.task.study, before, after, evidence: { ...citedResultEvidence(reference), ...evidence },
    runId: run.id, origin: run.mode, taskCardId: run.task.taskCardId, taskCardVersion: run.task.taskCardVersion,
    title: `${study.name} · ${args.analysis}`,
    type: establishing ? '建立基线' : conflict ? '来源冲突' : matured && relation === '同一终点的后续分析' ? '分析成熟'
      : match || sameEndpoint ? '证据更新' : '新增终点',
    priority: run.task.priorityRules && Object.hasOwn(run.task.priorityRules, args.endpoint)
      ? run.task.priorityRules[args.endpoint] : '周审', date: data.date, relation, background,
    summary: `${args.endpoint}（${args.stage}）报告 ${[after.result, after.leading, after.interval, after.pValue].filter(Boolean).join(' · ')}。`,
    boundary: (background ? `${relation}，既有结果仅作背景参考。` : '') +
      (conflict ? '同一分析的结果与已确认版本不一致，请核对两侧原文。' : '') + args.boundary,
    task: args.openQuestion || (gaps.length ? `补查：${gaps.join('；')}。` : '核对各组结果、原文定位及解读边界。'),
    taskKind: args.openQuestion ? (/组分/.test(args.openQuestion) ? '组分数据待提取' : '材料待提取')
      : gaps.length ? '材料待提取' : matured ? '等待读出' : '证据核对',
    priorityReason: ruled ? `任务卡规则：${args.endpoint}` : '任务卡未设规则，默认周审',
    ...(conflict && { conflict: true }),
    ...(gaps.length && { missingFields: gaps }),
    ...(data.materialScope && { materialScope: data.materialScope }),
    ...(related.length && { related }),
    ...(hit?.result.data.records.find(row => row.pmid === args.pmid)?.paths && {
      paths: hit.result.data.records.find(row => row.pmid === args.pmid).paths }),
    studyDetails: { ...study, design: registry.design, population: registry.population, arms: registry.arms }
  }
  const insert = insertEvent(db, event, {
    firstHitAt: hit?.at ?? article.at, discoverySource: run.mode === 'live' ? 'agent_proactive' : 'unknown'
  })
  return { state: 'ok', eventId: id, reused: !insert.changes }
}

function missingFields(args, data) {
  const gaps = []
  if (args.effect && !args.effect.ciLevel) gaps.push('效应量的置信区间')
  if (args.p && args.p.adjustedForMultiplicity == null) gaps.push('P 值是否经过多重性调整')
  if (args.arms.some(arm => arm.N == null && /%/.test(`${arm.value}${arm.unit || ''}`))) gaps.push('各组事件数与分母')
  return [...new Set([...(args.missingFields || []), ...gaps])]
}

function saveFollowup(db, run, args) {
  const { eventId, sourceId, expectedVersion } = run.followup
  return transaction(db, () => {
    const row = db.prepare('SELECT data, status, version FROM events WHERE id = ?').get(eventId)
    const event = row && JSON.parse(row.data)
    if (event?.recheck?.runId === run.id) return { state: 'ok', eventId, reused: true }
    if (!row || row.version !== expectedVersion || row.status !== 'pending') {
      return failure('原事件已更新，无法写入此次补检建议。')
    }
    const existingSections = Object.entries(event.evidence ?? {})
      .filter(([id]) => id !== sourceId)
      .map(([id, source]) => ({ id, text: source.text || '' }))
    const checked = checkCitations(args, [
      ...existingSections,
      { id: 'supplement', text: event.evidence[sourceId].text }
    ])
    if (checked.error) return checked
    const sources = [...new Set(checked.sections.map(section => section.id === 'supplement' ? sourceId : section.id))]
    const after = resultFromCandidate(args, sources)
    event.recheck = { runId: run.id, sourceId, after, boundary: args.boundary, task: args.openQuestion }
    db.prepare('UPDATE events SET data = ?, version = version + 1 WHERE id = ?').run(JSON.stringify(event), eventId)
    return { state: 'ok', eventId }
  })
}

function resultFromCandidate(args, sources) {
  const { effect, p, arms } = args
  return {
    endpoint: args.endpoint, stage: args.stage, analysisSet: args.analysisSet, timepoint: args.timepoint, measureVersion: args.measureVersion,
    leading: effect ? `${effect.type} ${effect.estimate}` : '',
    interval: effect?.ciLevel ? `${effect.ciLevel.replace(/%$/, '')}% CI ${effect.lower}–${effect.upper}` : '',
    pValue: p ? `P ${p.operator} ${p.value}` : '',
    result: arms.map(arm => {
      const fraction = arm.n == null ? (arm.N == null ? '' : `N=${arm.N}`) : `${arm.n}/${arm.N}`
      return [
        arm.value == null ? '' : `${arm.value}${arm.unit && arm.unit !== '%' ? ' ' + arm.unit : arm.unit === '%' && !arm.value.endsWith('%') ? '%' : ''}`,
        fraction && arm.value != null ? `（${fraction}）` : fraction, arm.name
      ].filter(Boolean).join(' ')
    }).join(' vs '),
    scope: [args.analysisSet, args.timepoint, args.measureVersion, args.endpointSummary].filter(Boolean).join(' · '),
    safety: args.safety, sources,
    structured: { analysis: args.analysis, arms, effect, p, fieldCitations: args.fieldCitations }
  }
}

function checkCitations(args, sections) {
  const byId = new Map(sections.map(section => [section.id, section]))
  const citations = args.fieldCitations
  if (!citations.endpoint || Object.values(citations).some(id => !byId.has(id))) return failure('请提供有效的终点和结果原文定位。')
  function cited(field, fallback) {
    const text = byId.get(citations[field] ?? citations[fallback])?.text
    return text?.normalize('NFKC').replace(/(?<=\d),(?=\d{3}\b)/g, '').replace(/\u2212/g, '-')
      .replace(/(?<=\d)[·•](?=\d)/g, '.').replace(/(?<![\d.])\.(?=\d)/g, '0.').replace(/(\d)\s*(?:per ?cent)\b/gi, '$1%')
  }
  function contains(value, field, fallback) {
    const text = cited(field, fallback)
    return text?.match(/(?<![\d.])-?\d+(?:\.\d+)?(?:\s*%)?/g)?.some(number => {
      const found = number.replace(/\s/g, '')
      return found === String(value) || (found.endsWith('%') && found.slice(0, -1) === String(value))
    })
  }
  for (const [index, arm] of args.arms.entries()) {
    const group = `arms.${index}`
    if ((arm.N != null && arm.N < 1) || (arm.n != null && (arm.N == null || arm.n > arm.N)) ||
        (arm.value == null && arm.n == null)) return failure(`第 ${index + 1} 组缺少有效结果或分子分母。`)
    for (const field of ['n', 'N', 'value']) {
      const value = arm[field]
      const reported = field === 'value' && arm.unit === '%' && value != null && !value.endsWith('%') ? value + '%' : value
      if (value != null && !contains(reported, `${group}.${field}`, citations[group] ? group : 'arms')) {
        return failure(`第 ${index + 1} 组的 ${field} 未出现在引用片段。`)
      }
    }
    const numberSource = cited(`${group}.n`, citations[group] ? group : 'arms')
    const totalSource = cited(`${group}.N`, citations[group] ? group : 'arms')
    if (arm.n != null && numberSource === totalSource && !new RegExp(`(?<!\\d)${arm.n}\\s*(?:/|(?:out )?of(?: the)?)\\s*${arm.N}(?!\\d)`, 'i')
      .test(numberSource || '')) return failure(`第 ${index + 1} 组的分子和分母未在所引片段配对出现。`)
  }
  if (args.effect) {
    const { estimate, ciLevel, lower, upper } = args.effect
    if (!contains(estimate, 'effect.estimate', 'effect')) return failure('效应量未出现在引用片段。')
    if ((ciLevel || lower || upper) && !(ciLevel && lower && upper &&
      contains(ciLevel.replace(/%$/, '') + '%', 'effect.ciLevel', 'effect') &&
      contains(lower, 'effect.lower', 'effect') && contains(upper, 'effect.upper', 'effect'))) {
      return failure('置信水平和区间上下限须与所引原文一致。')
    }
  }
  if (args.p) {
    const value = args.p.value.replace('.', '\\.')
    const operator = args.p.operator.replace('<=', '≤').replace('>=', '≥')
    const symbol = { '≤': '(?:≤|<=)', '≥': '(?:≥|>=)' }[operator] ?? operator
    const text = cited('p.value', 'p') || ''
    const match = new RegExp(`(?:\\bp(?:[- ]?value)?|p\\s*值)\\s*${symbol}\\s*${value}(?!\\d|\\.\\d)`, 'i')
    if (!match.test(text) || (args.p.adjustedForMultiplicity != null && !citations['p.adjustedForMultiplicity'])) {
      return failure('请定位与原文一致的 P 值、比较符号及已填写的多重性处理说明。')
    }
  }
  if (args.timepoint && (!citations.timepoint || (args.timepoint.match(/\d+(?:\.\d+)?/g) || [])
    .some(value => !contains(value, 'timepoint')))) return failure('请定位与原文一致的观察时间窗。')
  if (args.measureVersion && !citations.measureVersion) return failure('请定位量表版本。')
  return { sections: [...new Set(Object.values(citations))].map(id => byId.get(id)) }
}

function failure(error) {
  return { state: 'failed', error }
}
