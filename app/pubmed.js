const PAGE = 50
const MAX_RECORDS = 200
const months = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' }
let nextSlot = 0

export async function searchPubmed({ query, from, through, dateRule }, {
  fetchImpl = fetch, signal, pageSize = PAGE, maxRecords = MAX_RECORDS
} = {}) {
  const range = `${from.replaceAll('-', '/')}:${through.replaceAll('-', '/')}`
  const dates = dateRule === 'published' ? `${range}[dp]` : `${range}[crdt] OR ${range}[dp]`
  const term = `(${query}) AND (${dates})`
  const ids = []
  let count = 0
  let pages = 0
  let translated = ''
  let incompleteReason = ''
  do {
    let result
    try {
      const payload = await readJson(address('esearch', {
        db: 'pubmed', retmode: 'json', retmax: String(pageSize), retstart: String(ids.length), term
      }), fetchImpl, signal)
      result = payload.esearchresult
      if (!result || result.ERROR) throw new Error(`PubMed 检索失败：${result?.ERROR || '返回格式无法识别'}`)
    } catch (error) {
      if (!pages) throw error
      incompleteReason = `第 ${pages + 1} 页读取失败：${error.message}`
      break
    }
    pages++
    count = Number(result.count || 0)
    translated ||= result.querytranslation || ''
    const page = result.idlist || []
    ids.push(...page)
    if (!page.length) break
  } while (ids.length < count && ids.length < maxRecords)
  const unique = [...new Set(ids)].slice(0, maxRecords)
  const rows = []
  for (let index = 0; index < unique.length; index += 100) {
    try {
      rows.push(...await summarize(unique.slice(index, index + 100), fetchImpl, signal))
    } catch (error) {
      if (!index) throw error
      incompleteReason ||= `题录读取中断：${error.message}`
      break
    }
  }
  const truncated = count > unique.length && !incompleteReason
  if (truncated) incompleteReason = `来源共 ${count} 条，超过单次上限 ${maxRecords} 条，请缩小观察窗或检索范围。`
  const undated = rows.filter(row => !row.date).length
  if (undated) incompleteReason ||= `${undated} 条题录缺少日期，未纳入。`
  const records = rows.filter(row => row.date && inWindow(row, from, through, dateRule))
  return {
    records, complete: !incompleteReason && ids.length >= count, truncated, total: count, pages,
    query: translated || term, excluded: rows.length - records.length,
    ...(incompleteReason && { incompleteReason })
  }
}

export async function readPubmedArticle(pmid, { fetchImpl = fetch, signal } = {}) {
  if (!/^\d{1,12}$/.test(String(pmid))) throw new Error('PMID 无效。')
  const raw = await readText(address('efetch', { db: 'pubmed', id: pmid, retmode: 'xml' }), fetchImpl, signal)
  const xml = raw.match(/<PubmedArticle\b[\s\S]*?<\/PubmedArticle>/)?.[0]
  if (!xml) throw new Error('PubMed 未返回该 PMID 的记录。')
  const own = xml.replace(/<ReferenceList>[\s\S]*?<\/ReferenceList>/g, '')
    .replace(/<CommentsCorrectionsList>[\s\S]*?<\/CommentsCorrectionsList>/g, '')
  const returned = first(own, 'PMID')
  if (returned && returned.trim() !== String(pmid)) throw new Error('PubMed 返回的 PMID 与请求不符。')
  const title = plain(first(own, 'ArticleTitle')) || `PMID ${pmid}`
  const indexedAt = historyDay(own, 'entrez') || historyDay(own, 'pubmed')
  const date = pubmedDay(own) || indexedAt
  if (!date) throw new Error('PubMed 记录缺少可识别的日期。')
  const sections = abstractSections(own)
  if (!sections.length) throw new Error(`PMID ${pmid} 在 PubMed 仅有题录，缺少可定位的摘要段落。请人工取得原文。`)
  const registered = [...new Set([...(first(own, 'DataBankList') || '').matchAll(/\bNCT\d{8}\b/g)].map(match => match[0]))]
  const unseen = registered.filter(nct => !sections.some(section => section.text.includes(nct)))
  if (unseen.length) {
    sections.push({ id: 'registry', anchor: 'abstract', location: 'PubMed 题录 · 登记号索引', text: `Trial registration: ${unseen.join(', ')}.` })
  }
  const revised = first(own, 'DateRevised')
  return {
    pmid: String(pmid), title, date, ...(indexedAt && { indexedAt }), sections,
    materialScope: '仅摘要（正文、表格、图注和附件未读取）',
    ...(revised && { revisedAt: blockDay(revised) })
  }
}

async function summarize(ids, fetchImpl, signal) {
  const payload = await readJson(address('esummary', { db: 'pubmed', id: ids.join(','), retmode: 'json' }), fetchImpl, signal)
  const result = payload.result
  if (!result) throw new Error('PubMed 题录返回格式无法识别。')
  return ids.map(pmid => {
    const row = result[pmid] || {}
    const history = status => row.history?.find?.(item => item.pubstatus === status)?.date
    const indexedAt = isoDay(history('entrez') || row.entrezdate || history('pubmed') || row.pubmedpubdate)
    const published = [isoDay(row.epubdate), isoDay(row.sortpubdate || row.pubdate)].filter(Boolean).sort()[0]
    return { pmid, title: plain(row.title || `PMID ${pmid}`).replace(/\.$/, ''), date: published || indexedAt, indexedAt }
  })
}

function abstractSections(xml) {
  const abstract = first(xml, 'Abstract') ?? xml
  const sections = []
  const used = new Set()
  const blocks = [...abstract.matchAll(/<AbstractText\b([^>]*)>([\s\S]*?)<\/AbstractText>/g)]
  blocks.forEach((match, index) => {
    const label = decode(/Label="([^"]+)"/.exec(match[1] || '')?.[1] || '')
    const text = plain(match[2])
    if (!text) return
    let id = sectionId(label, index)
    if (used.has(id)) id = `${id}${index + 1}`
    used.add(id)
    sections.push({ id, anchor: 'abstract', location: label ? `摘要 · ${label}` : '摘要', text })
  })
  return sections.slice(0, 19)
}

function sectionId(label, index) {
  const key = label.toLowerCase()
  if (/result|finding|outcome/.test(key)) return 'results'
  if (/method|design|intervention/.test(key)) return 'methods'
  if (/conclu|interpretation/.test(key)) return 'conclusion'
  if (/registration/.test(key)) return 'registration'
  if (/background|aim|purpose|objective|introduction/.test(key)) return 'background'
  return index === 0 ? 'abstract' : `abstract${index + 1}`
}

function pubmedDay(xml) {
  const electronic = xml.match(/<ArticleDate\b[^>]*>([\s\S]*?)<\/ArticleDate>/)?.[1]
  const pub = first(xml, 'PubDate') || ''
  const days = [electronic && blockDay(electronic), blockDay(pub) || isoDay(first(pub, 'MedlineDate'))].filter(Boolean)
  return days.sort()[0] || ''
}

function historyDay(xml, status) {
  const block = xml.match(new RegExp(`<PubMedPubDate PubStatus="${status}">([\\s\\S]*?)<\\/PubMedPubDate>`))?.[1]
  return block ? blockDay(block) : ''
}

function blockDay(block) {
  return compose(first(block, 'Year'), first(block, 'Month'), first(block, 'Day'))
}

function compose(year, month, day) {
  if (!year) return ''
  const key = String(month || '01').trim()
  const mm = /^\d+$/.test(key) ? key.padStart(2, '0') : months[key.slice(0, 3).toLowerCase()] || '01'
  const value = `${year.trim()}-${mm}-${String(day || '01').trim().padStart(2, '0')}`
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''
}

function isoDay(value) {
  if (!value) return ''
  const text = String(value).trim()
  const iso = text.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/)
  if (iso) return compose(iso[1], iso[2], iso[3])
  const words = text.match(/(\d{4})(?:\s+([A-Za-z]{3})[a-z]*(?:\s+(\d{1,2}))?)?/)
  return words ? compose(words[1], words[2], words[3]) : ''
}

function inWindow(row, from, through, dateRule) {
  const inside = day => Boolean(day) && day >= from && day <= through
  return inside(row.date) || (dateRule !== 'published' && inside(row.indexedAt))
}

function first(xml, tag) {
  return xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`))?.[1]
}

function plain(value) {
  return decode(String(value || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

function decode(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

function address(tool, values) {
  const params = new URLSearchParams({ ...values, tool: 'medical-intelligence' })
  if (process.env.MI_NCBI_EMAIL) params.set('email', process.env.MI_NCBI_EMAIL)
  if (process.env.MI_NCBI_API_KEY) params.set('api_key', process.env.MI_NCBI_API_KEY)
  return `${process.env.MI_PUBMED_BASE || 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'}/${tool}.fcgi?${params}`
}

async function readJson(url, fetchImpl, signal) {
  const text = await readText(url, fetchImpl, signal)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('PubMed 返回格式无法识别。')
  }
}

async function readText(url, fetchImpl, signal) {
  for (let attempt = 0; ; attempt++) {
    if (fetchImpl === fetch) await throttle()
    const timeout = AbortSignal.timeout(12_000)
    let response
    try {
      response = await fetchImpl(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch (error) {
      signal?.throwIfAborted()
      throw new Error(error.name === 'TimeoutError' ? 'PubMed 请求超时。' : '无法连接 PubMed，请检查网络或 MI_PUBMED_BASE。')
    }
    if (response.ok) return response.text()
    if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
      await new Promise(resolve => setTimeout(resolve, fetchImpl === fetch ? 1000 : 0))
      continue
    }
    throw new Error(`PubMed 请求失败（HTTP ${response.status}）。`)
  }
}

async function throttle() {
  const gap = process.env.MI_NCBI_API_KEY ? 110 : 350
  const now = Date.now()
  const wait = Math.max(0, nextSlot - now)
  nextSlot = now + wait + gap
  if (wait) await new Promise(resolve => setTimeout(resolve, wait))
}
