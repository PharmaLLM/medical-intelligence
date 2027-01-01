import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { disclosures, studies } from './replay.js'
import { replayDisclosures, selectArticle, selectRegistration } from './select-case.js'

const final = disclosures.find(item => item.id === 'flaura-os-final')
const flaura = studies[final.study]
const flauraArticle = {
  pmid: '31751012', date: '2019-11-21', title: 'FLAURA · Overall Survival with Osimertinib',
  sections: [
    { id: 'endpoint', anchor: 'abstract', location: '摘要 · 研究及终点',
      text: 'Trial registration: NCT02296125. Final overall survival analysis.' },
    { id: 'results', anchor: 'abstract', location: '摘要 · Results',
      text: `38.6 versus 31.8 months; ${final.leading}; ${final.interval}; ${final.pValue}.` }
  ]
}
const articles = [selectArticle, flauraArticle]
const registrations = [selectRegistration, {
  nct: final.study, title: flaura.name, design: flaura.design, population: flaura.population,
  arms: flaura.arms, version: '封存演练研究资料'
}]

const catalog = [
  { name: 'search_literature', properties: { query: 'string', from: 'string', through: 'string' } },
  { name: 'read_article', properties: { pmid: 'string' } },
  { name: 'read_trial', properties: { nct: 'string' } },
  { name: 'search_meetings', properties: { study: 'string', query: 'string', from: 'string', through: 'string' } },
  { name: 'search_competitors', properties: { study: 'string', query: 'string', from: 'string', through: 'string' } }
].map(({ name, properties }) => ({
  name, description: '公开材料离线演练',
  inputSchema: {
    type: 'object',
    properties: Object.fromEntries(Object.entries(properties).map(([key, type]) => [key, { type }])),
    required: Object.keys(properties)
  }
}))

export async function createReplayHttpServer() {
  const server = createServer(async (req, res) => {
    if (req.url !== '/mcp') return res.writeHead(404).end()
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
    const chunks = []
    try {
      for await (const chunk of req) chunks.push(chunk)
      const request = JSON.parse(Buffer.concat(chunks))
      if (request.id === undefined) return res.writeHead(202).end()
      const result = handle(request)
      const reply = result === undefined ? { error: { code: -32601, message: 'Method not found' } } : { result }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply }))
    } catch {
      res.writeHead(400).end()
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const replay = await createReplayHttpServer()
  console.log(replay.url)
}

function handle({ method, params }) {
  if (method === 'initialize') return {
    protocolVersion: params.protocolVersion, capabilities: { tools: {} },
    serverInfo: { name: 'Medical intelligence offline replay', version: '1.0.0' }
  }
  if (method === 'tools/list') return { tools: catalog }
  if (method !== 'tools/call') return
  const args = params.arguments
  if (params.name === 'search_literature') {
    const tokens = args.query.toLowerCase().match(/[a-z]{3,}/g) || []
    const records = articles.filter(({ title, date }) => args.from <= date && date <= args.through &&
      tokens.some(token => title.toLowerCase().includes(token))).map(({ pmid, title, date }) => ({ pmid, title, date }))
    return result({ records, complete: true })
  }
  if (params.name === 'read_article') {
    const article = articles.find(item => item.pmid === args.pmid)
    if (article) return result(article)
  }
  if (params.name === 'read_trial') {
    const registration = registrations.find(item => item.nct === args.nct)
    if (registration) return result(registration)
  }
  const kind = { search_meetings: 'meeting', search_competitors: 'competitor' }[params.name]
  if (kind) {
    const records = replayDisclosures[kind].filter(row => row.study === args.study && row.date >= args.from && row.date <= args.through)
    return result({ records, complete: true })
  }
  return { isError: true, content: [{ type: 'text', text: '离线材料库未找到该记录。' }] }
}

function result(structuredContent) {
  return { content: [], structuredContent }
}
