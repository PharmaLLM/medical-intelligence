export const disclosure = { params: ['study', 'query', 'from', 'through'], top: [], list: 'records',
  item: ['id', 'study', 'date', 'publisher', 'title', 'location', 'url', 'text'] }
export const contracts = {
  search: { label: '文献检索 search', params: ['query', 'from', 'through'], top: [], list: 'records', item: ['pmid', 'title', 'date'] },
  article: { label: '论文读取 article', params: ['pmid'], top: ['pmid', 'title', 'date'], list: 'sections', item: ['id', 'location', 'anchor', 'text'] },
  trial: { label: '试验登记 trial', params: ['nct'], top: ['nct', 'title', 'design', 'population', 'arms', 'version', 'updatedAt', 'status', 'enrollment'] },
  meeting: { label: '会议 meeting', ...disclosure },
  competitor: { label: '企业动态 competitor', ...disclosure }
}
export const aliases = {
  pmid: ['pmid', 'pubmedid', 'pubmed_id'], title: ['title', 'brieftitle', 'name'], date: ['date', 'pubdate', 'publishdate', 'publishedat'],
  nct: ['nct', 'nctid', 'nct_id'], study: ['study', 'nct', 'nctid'], url: ['url', 'link', 'sourceurl'], text: ['text', 'abstract', 'content', 'summary'],
  version: ['version', 'lastupdatepostdate'], updatedAt: ['updatedat', 'lastupdatepostdate'], status: ['status', 'overallstatus'],
  enrollment: ['enrollment', 'enrollmentcount'], publisher: ['publisher', 'source', 'sponsor'], arms: ['arms', 'interventions']
}
export function probeKey(server, operation) {
  return JSON.stringify([URL.parse(server.url)?.href, operation, server.actions[operation]])
}
export const key = path => JSON.stringify(path)
export const show = path => path.join('.') || '（根）'
export const within = (path, prefix) => prefix.every((part, index) => path[index] === part)

export function guess(name, candidates) {
  const wanted = aliases[name] || [name.toLowerCase()]
  return candidates.find(field => wanted.includes(String(field.path.at(-1)).toLowerCase()))
}
export function parseJson(text, label) {
  try {
    return JSON.parse(text.trim() || '{}')
  } catch {
    throw new Error(`${label}须使用有效的 JSON。`)
  }
}
