import { once } from 'node:events'
import { createServer } from 'node:http'
import { readTrial } from './ctgov.js'
import { readPubmedArticle, searchPubmed } from './pubmed.js'

const catalog = [
  { name: 'search_literature', properties: { query: 'string', from: 'string', through: 'string' } },
  { name: 'read_article', properties: { pmid: 'string' } },
  { name: 'read_trial', properties: { nct: 'string' } }
].map(({ name, properties }) => ({
  name, description: '公开主通道：PubMed 与 ClinicalTrials.gov',
  inputSchema: {
    type: 'object',
    properties: Object.fromEntries(Object.entries(properties).map(([key, type]) => [key, { type }])),
    required: Object.keys(properties)
  }
}))

export async function createPublicHttpServer(options = {}) {
  const server = createServer(async (req, res) => {
    if (req.url !== '/mcp') return res.writeHead(404).end()
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
    const chunks = []
    let request
    try {
      for await (const chunk of req) chunks.push(chunk)
      request = JSON.parse(Buffer.concat(chunks))
      if (request.id === undefined) return res.writeHead(202).end()
      const result = await handle(request, options)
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

async function handle({ method, params }, options) {
  if (method === 'initialize') return {
    protocolVersion: params.protocolVersion, capabilities: { tools: {} },
    serverInfo: { name: 'Medical intelligence public sources', version: '1.0.0' }
  }
  if (method === 'tools/list') return { tools: catalog }
  if (method !== 'tools/call') return
  const args = params.arguments || {}
  try {
    if (params.name === 'search_literature') return result(await searchPubmed(args, options))
    if (params.name === 'read_article') return result(await readPubmedArticle(args.pmid, options))
    if (params.name === 'read_trial') return result(await readTrial(args.nct, options))
    return { isError: true, content: [{ type: 'text', text: '公开主通道未提供该工具。' }] }
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] }
  }
}

function result(structuredContent) {
  return { content: [], structuredContent }
}
