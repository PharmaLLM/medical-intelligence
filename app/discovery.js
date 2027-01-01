import { searchQueries } from './task-cards.js'
import { identityLink } from './workspace-records.js'

export function inTaskWindow(row, task) {
  const inside = day => Boolean(day) && day >= task.from && day <= task.through
  return inside(row.date) || (task.dateRule !== 'published' && inside(row.indexedAt))
}

export async function discover(sources, task, query, signal) {
  const paths = searchQueries(task, query, { boolean: Boolean(sources.isPublic?.('search')) })
  const seen = new Map()
  const used = []
  let first
  let failure
  let total = 0
  let truncated = false
  for (const item of paths) {
    const result = await sources.call('search', {
      query: item.query, from: task.from, through: task.through, ...(task.dateRule === 'published' && { dateRule: 'published' })
    }, signal)
    if (result.state !== 'ok') {
      failure ||= result
      used.push({ path: item.path, query: item.query, hits: 0, complete: false, failed: true, reason: `${item.path}失败：${result.error}` })
      continue
    }
    first ||= result
    const data = result.data
    const rows = data.records.filter(row => inTaskWindow(row, task))
    total += data.truncated ? data.total ?? data.records.length : rows.length
    truncated ||= data.truncated === true
    used.push({
      path: item.path, query: item.query, hits: rows.length, total: data.truncated ? data.total ?? data.records.length : rows.length,
      complete: data.complete === true, ...(data.pages && { pages: data.pages }),
      ...(!data.complete && { reason: data.incompleteReason || `${item.path}只返回部分结果。` })
    })
    for (const row of rows) {
      const current = seen.get(row.pmid)
      if (current) current.paths.push(item.path)
      else seen.set(row.pmid, { ...row, paths: [item.path] })
    }
  }
  if (!first) return failure || { state: 'failed', error: '任务卡没有可用的检索式。' }
  const rank = row => (row.paths.includes('研究追踪') ? 2 : 0) + (row.paths.includes('未解问题') ? 1 : 0)
  return {
    ...first, data: {
      records: [...seen.values()].sort((a, b) => rank(b) - rank(a)),
      complete: used.every(path => path.complete), truncated, total, paths: used
    }
  }
}

export function handledPmids(db, study, mode) {
  return new Set(db.prepare("SELECT id FROM events WHERE id LIKE ? AND json_extract(data, '$.study') = ?")
    .all(`agent-${mode}-%`, study).map(row => row.id.split('-')[2]))
}

export function hasIdentity(db, run, article) {
  return article.sections.some(section => new RegExp(`\\b${run.task.study}\\b`, 'i').test(section.text)) ||
    Boolean(identityLink(db, run.mode, run.task.study, article.pmid))
}

export function runOutcome(db, run, calls, { coverage, candidate, done, finalText = '' }) {
  const searches = calls.filter(call => call.operation === 'search' && call.result?.state === 'ok')
  const articles = calls.filter(call => call.operation === 'article' && call.result?.state === 'ok').map(call => call.result.data)
  const records = [...new Map(searches.flatMap(call => call.result.data.records).map(row => [row.pmid, row])).values()]
  const failures = calls.filter(call => call.result?.state === 'failed')
  const live = run.mode === 'live' && !run.followup
  const chosen = candidate && calls.find(call => call.result === candidate)?.args?.pmid
  const unverified = live ? articles.filter(article => !hasIdentity(db, run, article))
    .map(({ pmid, title, date }) => ({ pmid, title, date })) : []
  const unprocessed = live ? records.filter(row => row.pmid !== chosen && !row.handled)
    .map(({ pmid, title, date, paths }) => ({ pmid, title, date, paths, read: articles.some(article => article.pmid === pmid) })) : []
  const broad = row => !row.read && row.paths?.length && row.paths.every(path => ['人群与干预', '同义词'].includes(path))
  const focusedHits = unprocessed.filter(row => !broad(row))
  const scope = articles.find(article => article.materialScope)?.materialScope
  const extra = live ? {
    hits: records.length, unprocessed: focusedHits.slice(0, 100), unverified,
    broadHits: unprocessed.filter(broad).slice(0, 50),
    ...(scope && { materialScope: scope }),
    ...(finalText && { modelNote: finalText.slice(0, 800) })
  } : {}
  const reasons = [...new Set(searches.flatMap(call => (call.result.data.paths || []).map(path => path.reason)).filter(Boolean))].join(' ')
  const partial = coverage === 'partial' ? `覆盖未完成：${reasons || '来源只返回部分结果。'}下次排程会从上次完整覆盖日补跑。` : ''
  if (candidate) {
    return { ...extra, outcome: 'candidate', extraNote: [partial, scope && `材料范围：${scope}。`,
      unprocessed.length && `另有 ${unprocessed.length} 条命中未送审，可在运行明细中逐条处理。`].filter(Boolean).join('') }
  }
  const window = run.task ? `${run.task.from} 至 ${run.task.through}` : ''
  const result = (outcome, note) => ({ ...extra, outcome, note })
  if (coverage === 'failed' && !run.followup) {
    const error = failures.find(call => call.operation === 'search')?.result.error
    if (error) return result(/映射|未公开配置/.test(error) ? 'mapping' : 'source_failed', `检索失败，本轮未取得覆盖。${error}`)
    return result('no_search', '本轮没有执行检索，未取得覆盖。请重新运行。')
  }
  if (coverage === 'complete' && !records.length && !run.followup) {
    return result('no_hits', `检索返回零匹配（${window}），本轮无候选。请核对任务卡检索词和观察窗。`)
  }
  if (live && records.length && records.every(row => row.handled)) {
    return result('all_handled', `命中的 ${records.length} 篇论文此前均已入队，本轮没有新候选。${partial}`)
  }
  const last = failures.at(-1)
  if (unverified.length && (!last || last.result.code === 'identity')) {
    return result('identity', `PMID ${unverified.map(item => item.pmid).join('、')} 的摘要和题录中没有 ${run.task.study}，研究身份待核实。请对照全文或登记页的出版物列表，确认后可重新分析。${partial}`)
  }
  if (last) {
    const error = last.result.error || ''
    if (/映射|未公开配置/.test(error)) return result('mapping', `来源映射需要修正：${error}请管理员在 MCP 配置中重新试检。`)
    if (last.operation === 'article') return result(/段落|题录/.test(error) ? 'no_sections' : 'source_failed', `论文读取未完成：${error}`)
    if (last.operation === 'trial') return result('source_failed', `试验登记读取未完成：${error}`)
    if (last.operation === 'candidate') return result('extraction', `候选未通过校验：${error}${partial}`)
    return result('budget', `${error}${partial}`)
  }
  if (partial) return result('partial', `${partial}已取得的 ${records.length} 条命中可单独核对。`)
  if (!done) return result('budget', `本轮在提交候选前停止，${records.length} 条命中待人工核对。`)
  return result('no_candidate', `命中 ${records.length} 条，但没有形成可送审的候选。${scope ? `材料范围：${scope}。` : ''}请在运行明细中核对命中列表。`)
}

export async function trialSearch(sources, task) {
  const result = sources.mode === 'replay'
    ? await sources.call('search', { query: task.keywords, from: task.from, through: task.through })
    : await discover(sources, task, task.keywords)
  if (result.state !== 'ok') return { error: result.error }
  const hits = new Set(result.data.records.map(row => row.pmid))
  const check = (list, expected) => (list || []).map(text => {
    const pmid = text.match(/(?:PMID\s*[:：]?\s*)?\b(\d{5,9})\b/i)?.[1]
    return { text, pmid, found: pmid ? hits.has(pmid) : null, passed: pmid ? hits.has(pmid) === expected : null }
  })
  return {
    from: task.from, through: task.through, complete: result.data.complete, count: hits.size,
    paths: result.data.paths || [{ path: '任务检索', query: task.keywords, hits: hits.size, complete: result.data.complete }],
    positives: check(task.knownPositives, true), negatives: check(task.knownNegatives, false),
    sample: result.data.records.slice(0, 5)
  }
}
