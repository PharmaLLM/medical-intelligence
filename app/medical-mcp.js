import { McpClient, McpConnectionClosedError, McpSessionExpiredError, StreamableHttpTransport } from '@earendil-works/pi-mcp'
import { createReplayHttpServer } from './replay-mcp.js'
import { createPublicHttpServer } from './public-mcp.js'
import { isDay, sourceRecord } from './disclosures.js'
import { McpConfigError, operations, readMcpConfig } from './mcp-settings.js'

const RECORD_CAP = 300
const PUBLIC_ID = 'public-sources'

export async function medicalSources(input, { replay = false, publicOptions } = {}) {
  const config = typeof input === 'string' ? await readMcpConfig(input) : input
  const liveMcp = Boolean(config?.enabled)
  const useReplay = !liveMcp && replay
  const fallback = liveMcp && config.publicFallback === true
  const replayServer = useReplay ? await createReplayHttpServer() : undefined
  const publicServer = (!liveMcp && !useReplay) || fallback ? await createPublicHttpServer(publicOptions) : undefined
  const publicEntry = publicServer && {
    id: PUBLIC_ID, label: 'PubMed 与 ClinicalTrials.gov', url: publicServer.url, headers: {},
    actions: {
      search: { tool: 'search_literature' },
      article: { tool: 'read_article' },
      trial: { tool: 'read_trial' }
    }
  }
  const servers = replayServer ? [{
    id: 'select-replay', label: '公开材料离线 MCP', url: replayServer.url, headers: {},
    actions: Object.fromEntries(Object.entries(operations).map(([action, tool]) => [action, { tool }]))
  }] : liveMcp ? [...config.servers.filter(server => server.enabled), ...(fallback ? [publicEntry] : [])] : [publicEntry]
  const connections = new Map()

  function getConnection(server) {
    if (!connections.has(server.id)) {
      const pending = connect(server).catch(error => {
        connections.delete(server.id)
        throw error
      })
      connections.set(server.id, pending)
    }
    return connections.get(server.id)
  }

  async function use(server, operation, signal, retry = true) {
    const pending = getConnection(server)
    try {
      return await operation(await pending)
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof McpConnectionClosedError) && !(error instanceof McpSessionExpiredError) &&
          !(error instanceof TypeError && error.cause)) throw error
      if (connections.get(server.id) === pending) {
        connections.delete(server.id)
        const connection = await pending.catch(() => undefined)
        await connection?.client.close()
      }
      if (!retry) throw error
      return operation(await getConnection(server))
    }
  }

  return {
    mode: useReplay ? 'replay' : 'live',
    connections: servers.map(({ id, label, actions }) => ({ id, label, actions: Object.keys(actions) })),
    supports: operation => servers.some(entry => Object.hasOwn(entry.actions, operation)),
    isPublic: operation => servers.find(entry => entry.actions[operation])?.id === PUBLIC_ID,
    async call(operation, args, signal) {
      const server = servers.find(entry => entry.actions[operation])
      if (!server) return { state: 'failed', error: '来源未配置自动连接，可从工作台导入获准材料。' }
      const { dateRule, ...vendorArgs } = args
      const input = server.id === PUBLIC_ID ? args : vendorArgs
      const result = server.actions[operation].paging
        ? await invokePages(server, operation, input, signal, use) : await invoke(server, operation, input, signal, use)
      if (result.state === 'ok' || !fallback || server === publicEntry || !publicEntry.actions[operation]) return result
      const backup = await invoke(publicEntry, operation, args, signal, use)
      if (backup.state !== 'ok') return result
      return { ...backup, fallbackFrom: { provider: result.provider, tool: result.tool, error: result.error } }
    },
    async close() {
      const clients = await Promise.allSettled(connections.values())
      connections.clear()
      await Promise.allSettled(clients.filter(item => item.status === 'fulfilled').map(item => item.value.client.close()))
      await replayServer?.close()
      await publicServer?.close()
    },
    async discover() {
      return Promise.all(servers.map(server => inspect(server, () => use(server, ({ tools }) => tools))))
    }
  }
}

export function probeMcpServer(server) {
  return inspect(server, async () => {
    const { client, tools } = await connect(server)
    await client.close()
    return tools
  }, true)
}

export async function probeMcpAction(server, operation, args) {
  const mapping = server.actions[operation]
  if (!mapping) throw new McpConfigError('请先为该动作选择上游工具。')
  let connection
  try {
    connection = await connect(server)
    const use = (_server, work) => work(connection)
    const raw = await use(server, ({ client, tools }) => {
      if (!tools.has(mapping.tool)) throw new Error('missing_tool')
      return client.callTool(mapping.tool, requestPayload(mapping, args), { timeoutMs: 20_000 })
    })
    const text = (raw.content || []).filter(item => item.type === 'text').map(item => item.text).join('\n')
    let payload = raw.structuredContent
    if (payload === undefined) {
      try { payload = JSON.parse(text) } catch { payload = undefined }
    }
    const preview = (payload === undefined ? text : JSON.stringify(payload, null, 2)).slice(0, 8000)
    if (raw.isError) return { passed: false, preview, fields: [], problem: '上游工具返回错误。' }
    if (payload === undefined) return { passed: false, preview, fields: [], problem: '返回内容不是结构化 JSON，无法满足工作台契约。' }
    const fields = fieldPaths(payload)
    const result = await invoke(server, operation, args, undefined, (_s, work) => work({
      tools: connection.tools, client: { callTool: async () => raw }
    }))
    if (result.state !== 'ok') return { passed: false, preview, fields, problem: contractProblem(operation, mapping, payload) }
    const data = result.data
    const problem = operation === 'article' && (data.pmid !== args.pmid ? '返回的 PMID 与试检值不一致。'
      : !data.sections.length ? '未返回可定位段落。' : '') ||
      operation === 'trial' && data.nct !== args.nct && '返回的 NCT 与试检值不一致。' ||
      ['search', 'meeting', 'competitor'].includes(operation) && !data.records.length && '试检返回零条记录，请换一个已知有结果的条件。'
    return { passed: !problem, preview, fields, data, ...(problem && { problem }) }
  } catch (error) {
    return { passed: false, preview: '', fields: [], problem: error instanceof McpConfigError ? error.message
      : error.message === 'missing_tool' ? '服务未公开配置的工具。' : '连接或授权失败，请检查服务配置。' }
  } finally {
    await connection?.client.close()
  }
}

function requestPayload(mapping, args) {
  const { delegate } = mapping
  const params = Object.fromEntries(Object.entries(args).map(([key, value]) => [mapping.params?.[key] || key, value]))
  return delegate ? {
    ...mapping.defaults, [delegate.nameParam ?? 'name']: delegate.name, [delegate.argsParam ?? 'arguments']: params
  } : { ...mapping.defaults, ...params }
}

function contractProblem(operation, mapping, payload) {
  const needs = {
    search: 'records（pmid、title、date）', article: 'pmid、title、date 和 sections（id、location、anchor、text）',
    trial: 'nct、title、design、population、arms、version',
    meeting: 'records（id、study、date、publisher、title、location、url）',
    competitor: 'records（id、study、date、publisher、title、location、url）'
  }[operation]
  let detail = ''
  try {
    const value = atPath(payload, mapping.resultPath || [])
    parseResult(operation, mapping.resultFields ? mapFields(value, mapping.resultFields) : value)
  } catch (error) {
    detail = /^[\w ]+$/.test(error.message) ? `字段 ${error.message} 缺失或格式不符。` : ''
  }
  return `${operation} 未达到工作台契约。${detail}需要 ${needs}，日期格式为 YYYY-MM-DD。`
}

function fieldPaths(value, path = [], out = []) {
  if (out.length >= 150 || path.length > 6) return out
  if (Array.isArray(value)) {
    out.push({ path, type: 'array' })
    if (value.length) fieldPaths(value[0], [...path, 0], out)
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) fieldPaths(item, [...path, key], out)
  } else if (path.length) out.push({ path, type: typeof value, sample: String(value ?? '').slice(0, 80) })
  return out
}

async function invokePages(server, operation, args, signal, use) {
  const mapping = server.actions[operation]
  const { param = 'page', nextPath, start = 1, maxPages = 5 } = mapping.paging
  const limit = Math.min(Math.max(Number(maxPages) || 5, 1), 10)
  const records = []
  let cursor = Array.isArray(nextPath) ? undefined : Number(start)
  let pages = 0
  let result
  let incompleteReason = ''
  let done = false
  while (pages < limit) {
    let next
    const page = await invoke(server, operation, cursor === undefined ? args : { ...args, [param]: cursor }, signal, use,
      value => { next = Array.isArray(nextPath) ? atPath(value, nextPath) : undefined })
    if (page.state !== 'ok') {
      if (!pages) return page
      incompleteReason = `第 ${pages + 1} 页读取失败：${page.error}`
      break
    }
    result ||= page
    pages++
    records.push(...page.data.records)
    if (Array.isArray(nextPath) ? next == null || next === '' : page.data.complete || !page.data.records.length) {
      done = true
      break
    }
    cursor = Array.isArray(nextPath) ? next : cursor + 1
  }
  const truncated = !done && !incompleteReason || records.length > RECORD_CAP
  if (truncated) incompleteReason ||= `已翻 ${pages} 页仍未取完，请缩小观察窗或检索范围。`
  return { ...result, data: {
    records: records.slice(0, RECORD_CAP), complete: done && !truncated, pages,
    ...(truncated && { truncated: true }), ...(incompleteReason && { incompleteReason })
  } }
}

async function inspect({ id, label, actions }, listTools, includeTools = false) {
  try {
    const tools = await listTools()
    const missing = [...new Set(Object.values(actions).map(mapping => mapping.tool))].filter(name => !tools.has(name))
    return { id, label, ready: !missing.length, missing, ...(includeTools && { tools: [...tools.values()] }) }
  } catch (error) {
    return { id, label, ready: false, missing: [], error: error instanceof McpConfigError
      ? error.message : '连接或授权失败，请检查服务配置。' }
  }
}

async function connect(server) {
  const headers = requestHeaders(server.headers)
  const client = new McpClient({
    name: 'medical-intelligence', version: '0.1.0', requestTimeoutMs: 20_000, protocol: server.protocol
  })
  try {
    await client.connect(new StreamableHttpTransport({ url: server.url, headers }))
    return { client, tools: new Map((await client.listTools()).map(tool => [tool.name, tool])) }
  } catch (error) {
    await client.close()
    throw error
  }
}

function requestHeaders(headers) {
  return Object.fromEntries(Object.entries(headers).map(([header, value]) => {
    if (typeof value === 'string') return [header, value]
    const token = process.env[value.env]
    if (!token) throw new McpConfigError(`缺少医学 MCP 凭据环境变量 ${value.env}。`)
    return [header, value.prefix + token]
  }))
}

async function invoke(server, operation, args, signal, use, inspectValue) {
  const mapping = server.actions[operation]
  const { delegate } = mapping
  const trace = { provider: server.id, tool: mapping.tool, ...delegate && { innerTool: delegate.name } }
  try {
    const result = await use(server, ({ client, tools }) => {
      if (!tools.has(mapping.tool)) throw new Error('missing_tool')
      const params = Object.fromEntries(Object.entries(args).map(([key, value]) => [mapping.params?.[key] || key, value]))
      const payload = delegate ? {
        ...mapping.defaults, [delegate.nameParam ?? 'name']: delegate.name, [delegate.argsParam ?? 'arguments']: params
      } : { ...mapping.defaults, ...params }
      return client.callTool(mapping.tool, payload, { signal, timeoutMs: 20_000 })
    }, signal, mapping.retryOnDisconnect !== false)
    if (result.isError) {
      const detail = result.content.filter(item => item.type === 'text').map(item => item.text).join(' ').trim()
      return { ...trace, state: 'failed', error: detail.slice(0, 400) || '医学工具返回错误。' }
    }
    const payload = result.structuredContent ?? JSON.parse(result.content.find(item => item.type === 'text')?.text || 'null')
    const value = atPath(payload, mapping.resultPath || [])
    inspectValue?.(value)
    const shaped = mapping.resultFields ? mapFields(value, mapping.resultFields) : value
    return { ...trace, state: 'ok', data: parseResult(operation, shaped) }
  } catch (error) {
    signal?.throwIfAborted()
    const message = error.message === 'missing_tool' ? '服务未公开配置的工具。'
      : error instanceof TypeError || error instanceof SyntaxError ? '医学工具返回与映射不匹配，或连接失败。'
        : '医学服务调用失败，请检查连接和授权。'
    return { ...trace, state: 'failed', error: message }
  }
}

function atPath(value, path) {
  return path.reduce((part, field) => part?.[field], value)
}

function mapFields(source, fields) {
  return Object.fromEntries(Object.entries(fields).map(([name, selector]) => {
    if (Array.isArray(selector)) return [name, atPath(source, selector)]
    if (Object.hasOwn(selector, 'value')) return [name, selector.value]
    return [name, atPath(source, selector.items).map(item => mapFields(item, selector.fields))]
  }))
}

function parseResult(operation, value) {
  if (operation === 'meeting' || operation === 'competitor') return pageRecords(value, sourceRecord)
  if (operation === 'search') return pageRecords(value, articleHeader)
  if (operation === 'trial') {
    const nct = field(value, 'nct', 12)
    if (!/^NCT\d{8}$/.test(nct)) throw new TypeError('nct')
    const updatedAt = value.updatedAt == null ? '' : field(value, 'updatedAt', 10)
    if (updatedAt && !isDay(updatedAt)) throw new TypeError('registry date')
    return {
      nct, title: field(value, 'title', 500), design: field(value, 'design'), population: field(value, 'population'),
      arms: field(value, 'arms'), version: field(value, 'version', 160), updatedAt,
      status: optionalField(value, 'status', 200),
      primaryOutcomes: Array.isArray(value.primaryOutcomes) ? value.primaryOutcomes.map(String).join(' · ').slice(0, 1800)
        : optionalField(value, 'primaryOutcomes'),
      enrollment: optionalField(value, 'enrollment', 100),
      resultsPosted: optionalField(value, 'resultsPosted', 100)
    }
  }
  return {
    ...articleHeader(value),
    ...(value.materialScope && { materialScope: optionalField(value, 'materialScope', 200) }),
    ...(isDay(value.revisedAt) && { revisedAt: value.revisedAt }),
    sections: value.sections.slice(0, 20).map(section => {
      const id = field(section, 'id', 60)
      if (!/^[a-z0-9_-]+$/i.test(id)) throw new TypeError('section id')
      const anchor = field(section, 'anchor', 120)
      if (!/^[a-z0-9_-]+$/i.test(anchor)) throw new TypeError('section anchor')
      return { id, anchor, location: field(section, 'location', 240), text: field(section, 'text', 6000) }
    })
  }
}

function pageRecords(value, mapRow) {
  const records = value.records.slice(0, RECORD_CAP).map(mapRow)
  const truncated = value.truncated === true || value.records.length > RECORD_CAP
  const complete = value.complete === true && !truncated
  return {
    records, complete,
    ...(truncated ? { truncated: true } : {}),
    ...(Number.isFinite(Number(value.total)) && value.total != null ? { total: Number(value.total) }
      : truncated ? { total: value.records.length } : {}),
    ...(Number.isInteger(value.pages) ? { pages: value.pages } : {}),
    ...(Number.isInteger(value.excluded) && value.excluded ? { excluded: value.excluded } : {}),
    ...(typeof value.query === 'string' && value.query ? { query: value.query.slice(0, 1500) } : {}),
    ...(typeof value.incompleteReason === 'string' && value.incompleteReason ? { incompleteReason: value.incompleteReason.slice(0, 300) }
      : truncated ? { incompleteReason: `来源返回超过 ${RECORD_CAP} 条，已截断。` } : {})
  }
}

function articleHeader(value) {
  const pmid = field(value, 'pmid', 12)
  const date = field(value, 'date', 10)
  if (!/^\d+$/.test(pmid) || !isDay(date)) throw new TypeError('article identity')
  const header = { pmid, date, title: field(value, 'title', 500) }
  if (value.indexedAt && isDay(String(value.indexedAt).slice(0, 10))) header.indexedAt = String(value.indexedAt).slice(0, 10)
  return header
}

function field(object, name, limit = 1800) {
  const input = object?.[name]
  const value = typeof input === 'number' && Number.isFinite(input) ? String(input) : input
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(name)
  return value.trim().slice(0, limit)
}

function optionalField(value, name, limit) {
  const input = value[name]
  if (input == null || input === '') return ''
  return typeof input === 'boolean' ? String(input) : field(value, name, limit)
}
