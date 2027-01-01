import { replayRoleText } from './replay-role-text.js'

export function comparisonKind(item) {
  if (item.correction) return 'correction'
  if (item.disclosureKey?.startsWith('registry:')) return 'registry'
  if (item.disclosureKey) return 'disclosure'
  if (item.relation === '建立基线' || !item.before?.sources?.length) return 'baseline'
  if (item.conflict) return 'conflict'
  if (item.relation === '同一终点的后续分析') return 'matured'
  if (item.relation === '同一终点的新材料版本') return 'same'
  if (item.relation === '同一研究的不同终点') return 'new'
  return 'different'
}

export function briefTitle(item, study) {
  const name = study?.name || ''
  const title = item.title || ''
  return name && !title.includes(name) ? `${name} · ${title}` : title
}

export function decisionText(item, study) {
  const name = study?.name || item.study
  const endpoint = `“${item.after.endpoint}”`
  const when = item.priority === '当日核实' ? '在当日' : item.priority === '优先复核' ? '尽快' : '在下次周审前'
  const action = {
    correction: `是否以更正后的${endpoint}结果替换简报 #${item.correction?.briefId} 中的结论`,
    registry: `是否需要根据 ${name} 的登记变更调整跟踪安排`,
    disclosure: `是否将这条${item.type}纳入 ${name} 的跟踪记录`,
    baseline: `是否以本次${endpoint}结果建立 ${name} 的证据基线`,
    conflict: `${name} ${endpoint}的两处结果不一致，应采用哪一版本或继续保留待核`,
    matured: `是否将 ${name} 的${endpoint}由“${item.before.stage}”更新为“${item.after.stage}”，并保留上期结果及其判定`,
    same: `是否用本次材料补充 ${name} 已有的${endpoint}记录`,
    new: `是否在 ${name} 证据表新增${endpoint}一行`,
    different: `是否在 ${name} 证据表为${endpoint}（${item.after.timepoint || item.after.analysisSet || item.after.stage}）单列一行`
  }[comparisonKind(item)]
  return `请${study?.domain ? `${study.domain}领域负责人` : '领域负责人'}${when}决定${action}。`
}

export function priorText(item) {
  const before = item.before
  if (comparisonKind(item) === 'baseline') return '此前没有已确认的基线，本次结果用于建立基线。'
  if (item.disclosureKey) return before.sources?.length ? `此前已签发的披露为“${before.result}”。` : '该来源此前没有已签发的版本。'
  return `${describe(before)}${before.scope ? `口径与判定：${sentence(before.scope)}` : ''}${before.safety ? `安全性：${sentence(before.safety)}` : ''}`
}

export function currentText(item, study) {
  const after = item.after
  if (item.disclosureKey) {
    return `${after.stage}于 ${item.date} 披露“${after.result}”。${after.scope ? `原文摘录：${sentence(after.scope.replace(/\n/g, '；'))}` : ''}`
  }
  const population = study?.population ? `适用人群为${study.population.replace(/[。.]$/, '').slice(0, 300)}。` : ''
  return `${population}${describe(after)}${after.scope ? `口径：${sentence(after.scope)}` : ''}${after.safety ? `安全性：${sentence(after.safety)}` : ''}`
}

export function alignmentText(item) {
  return {
    correction: '本条更正已签发的结果，原简报保留。',
    registry: '登记字段变化只说明研究计划或状态，不能据此推断临床结果。',
    disclosure: '本条按披露方原文记录，正式结果以论文或监管原件为准。',
    baseline: '无上期结果可比。',
    conflict: '同一分析的两处数字不一致，需核对版本、分母、脚注和勘误。',
    matured: '同一研究、同一终点的不同分析阶段，两次结果各自保留原有的分析时点和置信水平。',
    same: '同一终点、同一分析阶段的新材料。',
    new: `两次结果的终点不同（${item.before.endpoint}与${item.after.endpoint}），上期结果仅作背景，效应量不能直接比较。`,
    different: `${item.relation}，口径不同，分列记录。`
  }[comparisonKind(item)]
}

export function actionText(item) {
  return {
    correction: '以更正后的字段更新证据表，并通知使用过原简报的成员。',
    registry: '核实变更时间和原因，必要时调整复查安排。',
    disclosure: '记录本次披露，等待正式发表或原件补齐细节。',
    baseline: '将本次结果作为后续监测的比较基线。',
    conflict: '保留两侧原文定位，冲突解决前不据此下确定结论。',
    matured: '用本次分析更新证据表，上期分析留在研究时间线中。',
    same: '将本次材料并入已有记录。',
    new: '在同一研究下单列该终点，原有终点保持不变，研究计数仍为一项。',
    different: '按观察窗或分析集分列，不与上期结果合并。'
  }[comparisonKind(item)]
}

export function followupText(item) {
  return replayRoleText(item, item.task || '')
}

export function registryChanges(item) {
  return String(item.after.scope || '').split('\n').map(line => {
    const match = line.match(/^(.+?)　([\s\S]*?) → ([\s\S]*)$/)
    return match && { field: match[1], before: match[2], after: match[3] }
  }).filter(Boolean)
}

function describe(result) {
  const stats = [result.leading, result.interval, result.pValue].filter(Boolean).join('，')
  const stage = result.stage ? `${result.stage}中，` : ''
  const value = result.result ? `${result.endpoint}的结果为 ${result.result}` : `报告了${result.endpoint}`
  return `${stage}${value}${stats ? `（${stats}）` : ''}。`
}

function sentence(text) {
  const value = String(text).trim()
  return /[。！？.!?]$/.test(value) ? value : `${value}。`
}
