import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openAccounts } from '../app/accounts.js'
import { openMcpSettings } from '../app/mcp-settings.js'
import { createReplayHttpServer } from '../app/replay-mcp.js'
import { medicalSources } from '../app/medical-mcp.js'
import { createServer as createWorkbench } from '../app/server.js'
import { openWorkspace } from '../app/store.js'

test('可配置的 HTTP 文献与 HTTP 登记分别路由，并转换服务商返回', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'select-mcp-'))
  const tokenEnv = 'MI_TEST_LITERATURE_AUTH'
  process.env[tokenEnv] = 'local-fixture-token'
  const methods = []
  let delegated
  let expired = false
  const http = createServer(async (req, response) => {
    assert.equal(req.headers['x-api-key'], 'local-fixture-token')
    assert.equal(req.headers['x-test-gateway'], 'local-fixture-token')
    assert.equal(req.headers['x-test-channel'], 'agent')
    if (req.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks))
    methods.push(request.method)
    if (expired && request.method === 'tools/call') {
      expired = false
      return response.writeHead(404).end()
    }
    if (request.id === undefined) {
      response.writeHead(202).end()
      return
    }
    const nested = request.params?.name === 'call_tool'
    if (nested) delegated = request.params.arguments
    const result = request.method === 'initialize' ? {
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'HTTP fixture', version: '1' }
    } : request.method === 'tools/list' ? {
      tools: ['find', 'call_tool'].map(name => ({ name, inputSchema: { type: 'object' } }))
    } : {
      content: [],
      structuredContent: nested ? {
        document: { pmid: delegated.parameters.id, title: 'fixture', date: '2024-05-25',
          sections: [{ id: 'results', location: 'Results', anchor: 'abstract', text: 'Fixture excerpt.' }] }
      } : {
        items: [{ study_id: 38796653, label: request.params.arguments.term, published_at: '2024-05-25' }],
        coverage_complete: false
      }
    }
    response.writeHead(200, { 'Content-Type': 'application/json',
      ...(request.method === 'initialize' ? { 'Mcp-Session-Id': 'fixture-session' } : {})
    })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
  }).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(async () => {
    await new Promise(resolve => http.close(resolve))
    delete process.env[tokenEnv]
    await rm(dir, { recursive: true, force: true })
  })
  const replay = await createReplayHttpServer()
  const path = join(dir, 'mcp.json')
  await writeFile(path, JSON.stringify({
    servers: [
      {
        id: 'lit', label: 'HTTP 文献', url: `http://127.0.0.1:${http.address().port}`,
        tokenEnv, tokenPrefix: '', tokenHeader: 'X-API-Key',
        headers: { 'X-Test-Gateway': { env: tokenEnv }, 'X-Test-Channel': 'agent' },
        actions: {
          search: {
            tool: 'find', params: { query: 'term' },
            resultFields: {
              records: { items: ['items'], fields: { pmid: ['study_id'], title: ['label'], date: ['published_at'] } },
              complete: ['coverage_complete']
            }
          },
          article: {
            tool: 'call_tool', delegate: { name: 'article.read', nameParam: 'tool_name', argsParam: 'parameters' },
            params: { pmid: 'id' }, resultPath: ['document']
          }
        }
      },
      {
        id: 'registry', label: '本地登记工具', url: replay.url,
        actions: { trial: { tool: 'read_trial' } }
      }
    ]
  }))
  const sources = await medicalSources(path)
  t.after(async () => {
    await sources.close()
    await replay.close()
  })
  assert.equal(sources.mode, 'live')
  assert.deepEqual((await sources.discover()).map(source => source.ready), [true, true])
  const search = await sources.call('search', { query: 'SELECT kidney', from: '2024-05-01', through: '2024-05-31' })
  assert.equal(search.provider, 'lit')
  assert.equal(methods.filter(method => method === 'initialize').length, 1)
  assert.equal(methods.filter(method => method === 'tools/list').length, 1)
  expired = true
  assert.equal((await sources.call('search', { query: 'reconnect', from: '2024-05-01', through: '2024-05-31' })).state, 'ok')
  assert.equal(methods.filter(method => method === 'initialize').length, 2)
  assert.equal(methods.filter(method => method === 'tools/list').length, 2)
  assert.deepEqual(search.data, { records: [{ pmid: '38796653', title: 'SELECT kidney', date: '2024-05-25' }], complete: false })
  const article = await sources.call('article', { pmid: '38796653' })
  assert.deepEqual(delegated, { tool_name: 'article.read', parameters: { id: '38796653' } })
  assert.equal(article.innerTool, 'article.read')
  assert.equal(article.data.sections[0].text, 'Fixture excerpt.')
  const registration = await sources.call('trial', { nct: 'NCT03574597' })
  assert.equal(registration.provider, 'registry')
  assert.equal(registration.data.nct, 'NCT03574597')
  const failed = await sources.call('trial', { nct: 'NCT00000000' })
  assert.equal(failed.state, 'failed')
  assert.match(failed.error, /离线材料库未找到/)
  await writeFile(path, JSON.stringify({ servers: [{ id: 'legacy', command: 'node', args: [] }] }))
  await assert.rejects(medicalSources(path), /已禁用 stdio MCP/)
})

test('管理员试连并保存 MCP 配置，重开工作区后使用启用的服务', async t => {
  const db = openWorkspace(':memory:')
  const accounts = await openAccounts(db, 'local-admin-password')
  await accounts.add({ username: 'analyst', name: 'BD', role: 'analyst', password: 'local-analyst-password' })
  const settings = await openMcpSettings(db)
  const upstream = await createReplayHttpServer()
  const workbench = createWorkbench(db, undefined, accounts, settings).listen(0, '127.0.0.1')
  let sources
  await once(workbench, 'listening')
  t.after(async () => {
    await sources?.close()
    await new Promise(resolve => workbench.close(resolve))
    await upstream.close()
    db.close()
  })
  const base = `http://127.0.0.1:${workbench.address().port}/api/agent/mcp`
  const admin = await accounts.login('admin', 'local-admin-password')
  const analyst = await accounts.login('analyst', 'local-analyst-password')
  const send = (method, data, path = '', cookie = admin) => fetch(`${base}${path}`, {
    method, headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  })
  assert.equal((await send('GET', undefined, '', analyst)).status, 403)
  assert.deepEqual(await (await send('GET')).json(), { enabled: false, servers: [], pending: false })
  const server = {
    id: 'local', label: '本地服务', url: upstream.url, enabled: true,
    actions: { search: { tool: 'search_literature' }, article: { tool: 'read_article' }, trial: { tool: 'read_trial' } }
  }
  const catalog = await (await send('POST', server, '/check')).json()
  assert.equal(catalog.ready, true)
  assert.equal(catalog.tools.find(tool => tool.name === 'read_trial').inputSchema.properties.nct.type, 'string')
  const invalid = await send('POST', { ...server, headers: { 'X-Test': { env: 'OPENAI_API_KEY' } } }, '/check')
  assert.equal(invalid.status, 400)
  assert.equal((await send('PUT', { enabled: true, servers: [{ ...server, enabled: false }] })).status, 400)
  const saved = await send('PUT', { enabled: true, servers: [{ ...server, id: 'disabled', enabled: false }, server] })
  assert.equal(saved.status, 200)
  assert.equal((await saved.json()).pending, true)
  assert.equal(settings.active.enabled, false)

  const reopened = await openMcpSettings(db)
  assert.equal(reopened.snapshot().pending, false)
  sources = await medicalSources(reopened.active)
  assert.equal(sources.mode, 'live')
  assert.deepEqual(sources.connections.map(connection => connection.id), ['local'])
  const trial = await sources.call('trial', { nct: 'NCT03574597' })
  assert.equal(trial.data.nct, 'NCT03574597')
  assert.equal(trial.provider, 'local')
})
