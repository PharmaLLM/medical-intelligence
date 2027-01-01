const fieldKeys = {
  endpoint: ['endpoint'], leading: ['effect.estimate', 'effect'], interval: ['effect.lower', 'effect.ciLevel', 'effect'],
  pValue: ['p.value', 'p'], result: ['arms'], safety: ['safety'], scope: ['timepoint', 'measureVersion', 'endpoint']
}

export function numbersIn(text) {
  return [...new Set((String(text || '').replace(/(?<=\d),(?=\d{3}\b)/g, '').match(/\d+(?:\.\d+)?%?/g) || []))]
}

function numberPattern(value) {
  const percent = value.endsWith('%')
  const [whole, fraction] = value.replace('%', '').split('.')
  const digits = whole.length > 3 ? whole.replace(/\B(?=(\d{3})+$)/g, ',?') : whole
  return new RegExp(`(?<![\\d.,])${digits}${fraction ? `[.·]${fraction}` : ''}(?!\\d|[.·]\\d)${percent ? '\\s*(?:%|per ?cent)' : ''}`, 'gi')
}

function cited(evidence, keys, sources) {
  const citations = evidence.structured?.fieldCitations || {}
  for (const key of keys) {
    const section = citations[key] || Object.entries(citations).find(([name]) => name.startsWith(`${key}.`))?.[1]
    if (!section) continue
    const id = evidence.sources.find(item => item === section) || evidence.sources.find(item => item.endsWith(`-${section}`))
    if (id && sources[id]) return id
  }
}

export function locateField(evidence, field, sources, text = evidence[field]) {
  const ids = evidence.sources.filter(id => sources[id])
  if (!ids.length) return undefined
  const change = evidence.revisedBy?.[field]
  if (change && sources[change]) return change
  const direct = cited(evidence, fieldKeys[field] || [], sources)
  if (direct) return direct
  if (field === 'result' && cited(evidence, ['effect'], sources)) return cited(evidence, ['effect'], sources)
  const values = numbersIn(text)
  let best = ids[0]
  let score = 0
  for (const id of ids) {
    if (sources[id].type === '试验登记') continue
    const hits = values.filter(value => numberPattern(value).test(sources[id].text || '')).length
    if (hits > score) [best, score] = [id, hits]
  }
  return best
}

export function locateFootnote(item) {
  const direct = cited(item.after, ['p.adjustedForMultiplicity'], item.sources)
  if (direct) return direct
  return item.after.sources.find(id => /多重性|multiplicity/i.test(item.sources[id]?.text || ''))
}

// Returns ranges in the source text: the supporting sentence and the exact values inside it.
export function highlightRanges(source, { field, text }) {
  const ranges = []
  if (field === 'footnote') {
    const match = /multiplicity|多重性|multiple comparisons|adjusted/i.exec(source)
    if (match) ranges.push([match.index, match.index + match[0].length])
  } else if (field === 'pValue') {
    const value = numbersIn(text)[0]
    if (value) {
      const loose = value.replace(/^0(?=\.)/, '0?').replace('.', '[.·]')
      const match = new RegExp(`\\bp(?:[- ]?value|\\s*值)?\\s*(?:[<=>≤≥]=?)\\s*${loose}(?!\\d)`, 'i').exec(source)
      if (match) ranges.push([match.index, match.index + match[0].length])
    }
  }
  if (!ranges.length && !['footnote', 'endpoint', 'scope'].includes(field)) {
    for (const value of numbersIn(text)) {
      for (const match of source.matchAll(numberPattern(value))) ranges.push([match.index, match.index + match[0].length])
    }
  }
  const sentences = splitSentences(source)
  if (!ranges.length) {
    return { sentence: ['footnote', 'endpoint', 'scope'].includes(field) && source.length <= 600 ? [0, source.length] : undefined, marks: [] }
  }
  const inside = ([from, to]) => ranges.filter(([start]) => start >= from && start < to)
  const weight = range => new Set(inside(range).map(([a, b]) => source.slice(a, b))).size
  const sentence = sentences.reduce((best, range) => weight(range) > weight(best) ? range : best, sentences[0])
  const marks = inside(sentence).sort((a, b) => a[0] - b[0]).filter((range, index, all) => !index || range[0] >= all[index - 1][1])
  return { sentence, marks }
}

function splitSentences(text) {
  const out = []
  let start = 0
  for (const match of text.matchAll(/(?:[.!?](?=\s+[A-Z(])|[。！？]|\n)/g)) {
    const end = match.index + 1
    if (/(?:\bvs|\bNo|\bFig|\bal|\bapprox)\.$/i.test(text.slice(start, end))) continue
    out.push([start, end])
    start = end
  }
  if (start < text.length) out.push([start, text.length])
  return out.length ? out : [[0, text.length]]
}
