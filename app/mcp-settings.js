import { readFile } from 'node:fs/promises'
import { validateHeaderName, validateHeaderValue } from 'node:http'

export const operations = {
  search: 'search_literature', article: 'read_article', trial: 'read_trial',
  meeting: 'search_meetings', competitor: 'search_competitors'
}

export class McpConfigError extends Error {}

export async function openMcpSettings(db, path) {
  db.exec('CREATE TABLE IF NOT EXISTS mcp_settings (id INTEGER PRIMARY KEY, config TEXT NOT NULL)')
  const read = db.prepare('SELECT config FROM mcp_settings WHERE id = 1')
  const write = db.prepare('INSERT OR REPLACE INTO mcp_settings (id, config) VALUES (1, ?)')
  const active = read.get()?.config ?? JSON.stringify(path ? await readMcpConfig(path) : { enabled: false, servers: [] })
  const snapshot = () => {
    const saved = read.get()?.config ?? active
    return { ...JSON.parse(saved), pending: saved !== active }
  }
  return {
    active: JSON.parse(active),
    snapshot,
    save(input) {
      write.run(JSON.stringify(withPublicFallback(input, true)))
      return snapshot()
    }
  }
}

export async function readMcpConfig(path) {
  return withPublicFallback(JSON.parse(await readFile(path, 'utf8')))
}

// With public fallback on, PubMed and ClinicalTrials.gov fill any unmapped core action.
function withPublicFallback(input, web = false) {
  if (input?.publicFallback !== true) return checkedConfig(input, web)
  const enabled = input.enabled ?? true
  if (typeof enabled !== 'boolean') throw new McpConfigError('请配置 MCP 启用状态和服务列表。')
  const config = checkedConfig({ ...input, enabled: false }, web)
  if (enabled && !config.servers.some(server => server.enabled && Object.keys(server.actions).length)) {
    throw new McpConfigError('启用在线 MCP 前，请至少为一个已启用的服务配置动作映射。')
  }
  return { ...config, enabled, publicFallback: true }
}

function checkedConfig(input, web = false) {
  const { enabled = true, servers } = input ?? {}
  if (typeof enabled !== 'boolean' || !Array.isArray(servers)) throw new McpConfigError('请配置 MCP 启用状态和服务列表。')
  const configured = servers.map(server => checkedMcpServer(server, web))
  if (new Set(configured.map(server => server.id)).size !== configured.length) throw new McpConfigError('MCP 服务编号须唯一。')
  if (enabled) {
    for (const operation of ['search', 'article', 'trial']) {
      if (!configured.some(server => server.enabled && Object.hasOwn(server.actions, operation))) {
        throw new McpConfigError(`启用在线 MCP 前，请配置 ${operation} 工具映射。`)
      }
    }
  }
  return { enabled, servers: configured }
}

export function checkedMcpServer(input, web = false) {
  if (!isRecord(input)) throw new McpConfigError('请提供 MCP 服务配置。')
  if (['command', 'args', 'env'].some(key => Object.hasOwn(input, key))) {
    throw new McpConfigError('已禁用 stdio MCP，请移除 command/args/env 并改用 Streamable HTTP URL。')
  }
  const { id, label, url: address, enabled = true, protocol, actions = {} } = input
  if (!nonempty(id) || !nonempty(label) || typeof enabled !== 'boolean') {
    throw new McpConfigError('请填写服务编号、服务名称和启用状态。')
  }
  const url = nonempty(address) && URL.parse(address)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new McpConfigError('请填写有效的 HTTP 或 HTTPS MCP 地址。')
  }
  if (process.env.MI_MCP_ALLOW_INSECURE_HTTP === '0' && url.protocol === 'http:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new McpConfigError('非本机 MCP 服务须使用 HTTPS。')
  }
  if (protocol !== undefined && !nonempty(protocol)) throw new McpConfigError('MCP 协议版本须为文本。')
  checkActions(actions)
  return { id: id.trim(), label: label.trim(), url: url.href, enabled, headers: checkedHeaders(input, web), protocol, actions }
}

function checkedHeaders({ headers = {}, tokenEnv, tokenHeader, tokenPrefix }, web) {
  if (!isRecord(headers)) throw new McpConfigError('MCP 请求头须使用 JSON 对象。')
  const entries = Object.entries(headers)
  if (tokenEnv) entries.unshift([tokenHeader || 'Authorization', { env: tokenEnv, prefix: tokenPrefix ?? 'Bearer ' }])
  return Object.fromEntries(entries.map(([header, value]) => {
    try {
      validateHeaderName(header)
      if (typeof value === 'string') {
        validateHeaderValue(header, value)
        return [header, value]
      }
      if (!isRecord(value) || !nonempty(value.env)) throw new Error()
      const { env, prefix = '' } = value
      if (typeof prefix !== 'string') throw new Error()
      validateHeaderValue(header, prefix)
      if (web && !/^MI_MCP_TOKEN_[A-Z0-9_]+$/.test(env)) {
        throw new McpConfigError('工作台凭据引用须使用 MI_MCP_TOKEN_ 开头的环境变量。')
      }
      return [header, { env, prefix }]
    } catch (error) {
      if (error instanceof McpConfigError) throw error
      throw new McpConfigError('MCP 请求头需填写名称和文本，或使用 env 引用凭据。')
    }
  }))
}

function checkActions(actions) {
  if (!isRecord(actions)) throw new McpConfigError('医学动作映射须使用 JSON 对象。')
  for (const [operation, mapping] of Object.entries(actions)) {
    if (!Object.hasOwn(operations, operation) || !isRecord(mapping) || !nonempty(mapping.tool)) {
      throw new McpConfigError('医学 MCP 配置包含未知动作或缺少工具名。')
    }
    const { params, defaults, resultPath, resultFields, delegate, retryOnDisconnect } = mapping
    if (params !== undefined && (!isRecord(params) || !Object.values(params).every(nonempty)) ||
        defaults !== undefined && !isRecord(defaults) || resultPath !== undefined && !isPath(resultPath) ||
        resultFields !== undefined && !areFields(resultFields) ||
        retryOnDisconnect !== undefined && typeof retryOnDisconnect !== 'boolean') {
      throw new McpConfigError(`${operation} 的参数或结果映射格式有误。`)
    }
    if (delegate !== undefined && (!isRecord(delegate) || !validDelegate(delegate))) {
      throw new McpConfigError('二阶段 MCP 动作需要内层工具名及互异的名称和参数字段。')
    }
  }
}

function validDelegate({ name, nameParam = 'name', argsParam = 'arguments' }) {
  return [name, nameParam, argsParam].every(nonempty) && nameParam !== argsParam
}

function areFields(fields) {
  return isRecord(fields) && Object.values(fields).every(selector => isPath(selector) || isRecord(selector) &&
    (Object.hasOwn(selector, 'value') || isPath(selector.items) && areFields(selector.fields)))
}

function isPath(value) {
  return Array.isArray(value) && value.every(part => typeof part === 'string' || Number.isInteger(part))
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
