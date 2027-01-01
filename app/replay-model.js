import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai'
import { selectTask } from './select-case.js'

export function replayDecision({ messages }) {
  const observations = messages.filter(message => message.role === 'toolResult')
  const results = Object.fromEntries(observations.map(message => [message.toolName, readObservation(message)]))
  const mayRead = name => !results[name] || (results[name].interrupted && observations.filter(item => item.toolName === name).length === 1)
  const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' })
  const input = messages.findLast(message => message.role === 'user')?.content
  const prompt = typeof input === 'string' ? input : input?.find(part => part.type === 'text')?.text
  if (prompt?.startsWith('补检核查')) {
    const data = JSON.parse(prompt.split('\n')[1])
    const prior = data.after.structured
    if (!prior || !mayRead('submit_evidence_candidate')) return fauxAssistantMessage('补检核查结束，请人工核对补检材料。')
    const fieldCitations = Object.fromEntries(Object.keys(prior.fieldCitations).map(key => [key, 'supplement']))
    return call('submit_evidence_candidate', {
      ...prior, fieldCitations, endpoint: data.after.endpoint, stage: data.after.stage, analysisSet: data.after.analysisSet,
      timepoint: data.after.timepoint, boundary: '请按补检摘录核对该项建议。'
    })
  }
  if (mayRead('find_literature')) {
    const query = prompt?.split('\n').find(line => line.startsWith('检索建议 '))?.slice(5) || selectTask.keywords
    return call('find_literature', { query })
  }
  const match = results.find_literature.data?.records[0]
  if (!match) return fauxAssistantMessage('未检索到适合演练的论文。')
  if (mayRead('read_article')) return call('read_article', { pmid: match.pmid })
  if (mayRead('read_trial')) return call('read_trial', {})
  if (mayRead('submit_evidence_candidate') && results.read_trial.data) {
    const args = submission(results.read_article.data)
    if (args) return call('submit_evidence_candidate', args)
  }
  return fauxAssistantMessage('本轮证据核对结束。')
}

function submission(article) {
  const result = article?.sections.find(section => section.id === 'results')?.text
  if (article?.pmid === '38796653') {
    const numbers = result?.match(/([\d.]+%) versus ([\d.]+%).+ratio ([\d.]+); 95% confidence interval ([\d.]+), ([\d.]+); P = (\d+(?:\.\d+)?)/i)
    if (!numbers) return undefined
    const [, semaglutide, placebo, estimate, lower, upper, value] = numbers
    return {
      pmid: article.pmid, analysis: '新增肾脏结局分析', endpoint: '肾脏复合终点', stage: '预设肾脏结局分析',
      analysisSet: 'SELECT 试验人群', arms: [{ name: '司美格鲁肽组', value: semaglutide }, { name: '安慰剂组', value: placebo }],
      effect: { type: 'HR', estimate, ciLevel: '95', lower, upper },
      p: { operator: '=', value, adjustedForMultiplicity: false },
      fieldCitations: { arms: 'results', effect: 'results', 'p.value': 'results', 'p.adjustedForMultiplicity': 'figure1', endpoint: 'endpoint' },
      endpointSummary: '肾病死亡、长期肾脏替代治疗、持续 eGFR <15、eGFR 持续下降至少 50% 或持续大量白蛋白尿。',
      boundary: '图注说明 P 值未经多重性调整。复合结果无法直接支持单个组分的结论。',
      openQuestion: '如需判断各组分，核对图 2 和补充材料，记录事件数及区间。'
    }
  }
  if (article?.pmid === '31751012') {
    const numbers = result?.match(/([\d.]+) versus ([\d.]+) months; HR ([\d.]+); ([\d.]+)% CI ([\d.]+)–([\d.]+); P = (\d+(?:\.\d+)?)/)
    if (!numbers) return undefined
    const [, osimertinib, comparator, estimate, ciLevel, lower, upper, value] = numbers
    return {
      pmid: article.pmid, analysis: '总生存期最终分析', endpoint: '总生存期（OS）', stage: '最终分析',
      analysisSet: '全部随机入组人群', arms: [{ name: '奥希替尼', value: osimertinib, unit: '个月' },
        { name: '吉非替尼或厄洛替尼', value: comparator, unit: '个月' }],
      effect: { type: 'HR', estimate, ciLevel, lower, upper }, p: { operator: '=', value },
      fieldCitations: { arms: 'results', effect: 'results', 'p.value': 'results', endpoint: 'endpoint' },
      boundary: '按原文保留置信水平，期中与最终分析沿时间线保留。'
    }
  }
}

function readObservation(message) {
  try {
    const text = message.content.find(part => part.type === 'text')?.text
    return text ? JSON.parse(text) : { interrupted: message.isError }
  } catch {
    return { interrupted: message.isError }
  }
}
