import { useEffect, useState } from 'react'
import { post, put, request } from '../lib/api.js'
import { localDay } from '../lib/format.js'
import { contracts, guess, key, parseJson, probeKey, show, within } from '../lib/mcp.js'
import { Badge, Button, Callout, Check, Disclosure, Field, Form, Input, Select, Stepper } from '../ui/index.jsx'

const endpoint = '/api/agent/mcp'
const pretty = value => JSON.stringify(value, null, 2)

function JsonView({ value }) {
  const text = typeof value === 'string' ? value : pretty(value).slice(0, 4000)
  const parts = text.split(/("(?:\\.|[^"\\])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g)
  return <pre className="code">{parts.map((part, i) => {
    if (i % 2 === 0) return part
    const color = part.startsWith('"') ? (part.endsWith(':') ? 'text-sky-300' : 'text-emerald-300') : /^[tfn]/.test(part) ? 'text-violet-300' : 'text-amber-300'
    return <span key={i} className={color}>{part}</span>
  })}</pre>
}

export default function McpSettings() {
  const [settings, setSettings] = useState(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [saved, setSaved] = useState(false)
  const [passed, setPassed] = useState(() => new Set())

  useEffect(() => { request(endpoint).then(setSettings, e => setError(e.message)) }, [])
  if (error) return <p className="form-error">{error}</p>
  if (!settings) return <div className="space-y-3" role="status" aria-label="正在读取 MCP 配置"><div className="skeleton h-24" /><div className="skeleton h-14" /></div>

  const { enabled, pending, servers, publicFallback } = settings
  async function save(next) {
    setSettings(await put(endpoint, next))
    setSaved(true)
    setEditing(null)
  }
  const mark = (id, ok) => setPassed(prev => { const next = new Set(prev); ok ? next.add(id) : next.delete(id); return next })

  if (editing !== null) return <ServerWizard initial={servers[editing]} onCancel={() => setEditing(null)} onProbed={mark}
    onSave={server => { const updated = servers.slice(); updated[editing] = server; return save({ enabled, publicFallback, servers: updated }) }} />

  return (
    <div className="space-y-5">
      {(pending || saved) && <Callout tone={pending ? 'accent' : 'ok'} role="status">{pending ? '配置将在工作台重启后生效。' : '配置已保存。'}</Callout>}
      <Form key={`${enabled}${publicFallback}`} className="rounded-xl bg-subtle p-4" submit="保存模式"
        onSubmit={(_, fields) => save({ enabled: fields.has('enabled'), publicFallback: fields.has('publicFallback'), servers })}>
        <Check label="下次启动使用在线 MCP" name="enabled" defaultChecked={enabled} />
        <Check label="未映射或调用失败时使用 PubMed 与 ClinicalTrials.gov" name="publicFallback" defaultChecked={publicFallback} />
        <p className="muted">不启用供应商 MCP 时，在线模式直接使用公开主通道。勾选公开通道兜底后，可以只映射供应商擅长的动作。</p>
      </Form>
      <div className="space-y-2">
        <div className="flex items-center justify-between"><h3 className="section-title">MCP 服务</h3>
          <Button size="sm" icon="plus" onClick={() => setEditing(servers.length)}>添加 MCP 服务</Button></div>
        {!servers.length && <p className="muted rounded-lg border border-dashed border-line-strong p-6 text-center">尚未添加 MCP 服务。</p>}
        {servers.map((server, index) => {
          const mapped = Object.keys(server.actions)
          return (
            <div key={server.id || index} className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-3.5">
              <div className="min-w-48 flex-1"><strong className="font-medium">{server.label}</strong><div className="muted truncate">{server.url}</div></div>
              <Badge tone={mapped.length ? 'accent' : 'warn'}>{mapped.length ? `已映射 ${mapped.join('、')}` : '待映射'}</Badge>
              <Badge dot tone={server.enabled ? 'ok' : 'neutral'}>{server.enabled ? '已启用' : '已停用'}</Badge>
              {mapped.filter(op => passed.has(probeKey(server, op))).map(op => <Badge key={op} tone="ok" icon="check">{op} 试检通过</Badge>)}
              <Button size="sm" onClick={() => setEditing(index)}>{mapped.length ? '编辑' : '配置映射'}</Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const steps = ['连接地址与鉴权', '工具发现与字段映射', '已知 PMID/NCT 试检验证']

function ServerWizard({ initial = {}, onCancel, onSave, onProbed }) {
  const [step, setStep] = useState(0)
  const [conn, setConn] = useState({ id: initial.id || '', label: initial.label || '', url: initial.url || '', enabled: initial.enabled ?? true,
    protocol: initial.protocol || '', headers: pretty(initial.headers || {}) })
  const [actionsText, setActionsText] = useState(pretty(initial.actions || {}))
  const [operation, setOperation] = useState(Object.keys(initial.actions || {})[0] || 'search')
  const [catalog, setCatalog] = useState(null)
  const [probe, setProbe] = useState(null)
  const [query, setQuery] = useState({ query: 'semaglutide', pmid: '38796653', nct: 'NCT03574597', from: localDay(-365), through: localDay() })
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  let actions = {}
  let invalid = false
  try { actions = parseJson(actionsText, '医学动作映射') || {} } catch { invalid = true }
  const mapping = actions[operation]
  const tools = catalog?.tools || []
  const bind = name => ({ name, value: conn[name], onChange: e => setConn({ ...conn, [name]: e.target.value }) })

  const serverInput = () => {
    if (!conn.label.trim() || !conn.id.trim() || !URL.parse(conn.url)) { setStep(0); throw new Error('请填写服务名称、服务编号和有效的 Streamable HTTP 地址。') }
    return { id: conn.id, label: conn.label, url: conn.url, enabled: conn.enabled, protocol: conn.protocol.trim() || undefined,
      headers: parseJson(conn.headers, '请求头'), actions: parseJson(actionsText, '医学动作映射') }
  }
  async function run(name, work) {
    setBusy(name); setError('')
    try { await work() } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  function writeAction(next) {
    const all = { ...parseJson(actionsText, '医学动作映射') }
    if (next) all[operation] = next
    else delete all[operation]
    setActionsText(pretty(all))
  }
  const guard = work => { setError(''); try { work() } catch (e) { setError(e.message) } }
  const setTool = tool => guard(() => { setProbe(null); writeAction(tool ? (mapping?.tool === tool ? mapping : { tool }) : undefined) })
  const setParam = (param, value) => guard(() => {
    const { params = {}, ...rest } = mapping
    const next = { ...params, [param]: value }
    if (!value.trim()) delete next[param]
    writeAction(Object.keys(next).length ? { ...rest, params: next } : rest)
  })
  const check = () => run('check', async () => {
    const result = await post(`${endpoint}/check`, serverInput())
    setCatalog(result)
    if (!result.error) setStep(1)
  })
  const runProbe = () => run('probe', async () => {
    const server = serverInput()
    setProbe(null)
    const result = await post(`${endpoint}/probe`, { server, operation, ...query })
    onProbed(probeKey(server, operation), result.passed)
    setProbe({ ...result, stamp: Date.now() })
  })

  const opSelect = <Select label="工作台动作" value={operation} onChange={e => { setOperation(e.target.value); setProbe(null) }}
    options={Object.fromEntries(Object.entries(contracts).map(([id, { label }]) => [id, `${label}${actions[id] ? ' ✓' : ''}`]))} />
  const names = [...new Set([...(mapping ? [mapping.tool] : []), ...tools.map(tool => tool.name)])]
  const tool = tools.find(item => item.name === mapping?.tool)
  const upstream = Object.keys(tool?.inputSchema?.properties || {})
  const fields = probe?.fields || []
  const catalogView = catalog && (catalog.error ? <p className="form-error">{catalog.error}</p> : <div className="space-y-2">
    {catalog.missing?.length > 0 && <p className="form-error">未发现已映射的工具 {catalog.missing.join('、')}</p>}
    <Disclosure title={`已连接，发现 ${tools.length} 个上游工具`} icon="checkCircle">
      {tools.map(item => <Disclosure plain key={item.name} title={item.name}>
        {item.description && <p className="text-[13px] text-ink-2">{item.description}</p>}<JsonView value={item.inputSchema || {}} /></Disclosure>)}
    </Disclosure>
  </div>)

  return (
    <form onSubmit={e => { e.preventDefault(); run('save', () => onSave(serverInput())) }} noValidate>
      <Stepper steps={steps} step={step} onStep={setStep} />
      <div key={step} className="stack animate-fade-up">
        {step === 0 && <>
          <div className="grid-2"><Input label="服务名称" required autoFocus {...bind('label')} /><Input label="服务编号" required {...bind('id')} /></div>
          <Input label="Streamable HTTP 地址" type="url" required placeholder="https://" {...bind('url')} />
          <Check label="启用此服务" checked={conn.enabled} onChange={e => setConn({ ...conn, enabled: e.target.checked })} />
          <Disclosure title="请求头和协议版本" icon="key" defaultOpen={Object.keys(initial.headers || {}).length > 0 || Boolean(initial.protocol)}>
            <Field label="请求头 JSON"><textarea className="code-input" rows={5} spellCheck={false} {...bind('headers')} /></Field>
            <p className="muted">通过 <code>{'{"env":"MI_MCP_TOKEN_VENDOR","prefix":"Bearer "}'}</code> 引用凭据。普通文本可用作渠道标识。</p>
            <Input label="协议版本（可选）" {...bind('protocol')} />
          </Disclosure>
          <div><Button icon="plug" disabled={Boolean(busy)} onClick={check}>{busy === 'check' ? '正在试连…' : '试连并查看工具'}</Button></div>
          <div aria-live="polite">{catalogView}</div>
        </>}

        {step === 1 && <>
          {catalogView || <div className="flex items-center justify-between gap-3 rounded-lg bg-subtle px-3.5 py-2.5 text-[13px] text-ink-2">
            试连后可从列表中选择上游工具。<Button size="sm" icon="plug" disabled={Boolean(busy)} onClick={check}>{busy === 'check' ? '正在试连…' : '试连'}</Button></div>}
          <div className="grid-2">
            {opSelect}
            {tools.length ? <Select label="上游工具" value={mapping?.tool || ''} onChange={e => setTool(e.target.value)}
              options={{ '': '不映射', ...Object.fromEntries(names.map(name => [name, name])) }} />
              : <Input label="上游工具" value={mapping?.tool || ''} onChange={e => setTool(e.target.value)} placeholder="先试连，或直接填写工具名" />}
          </div>
          {['meeting', 'competitor'].includes(operation) && <p className="muted">该动作须试检通过并重启后，才能用于自动采集。</p>}
          {tool?.description && <p className="muted">{tool.description.slice(0, 300)}</p>}
          {mapping && <>
            <datalist id="upstream-params">{upstream.map(name => <option key={name} value={name} />)}</datalist>
            <div className="grid-2">{contracts[operation].params.map(param => <Input key={param} label={`参数 ${param} →`} list="upstream-params"
              placeholder={param} value={mapping.params?.[param] || ''} onChange={e => setParam(param, e.target.value)} />)}</div>
            {fields.length > 0 ? <MappingFields key={probe.stamp} operation={operation} fields={fields} mapping={mapping} onApply={next => guard(() => writeAction(next))} />
              : <p className="muted">完成一次试检后，可在这里按上游返回的字段配置返回映射。</p>}
            <div><h4 className="section-title mb-1.5">映射预览</h4><JsonView value={{ [operation]: mapping }} /></div>
          </>}
          <Disclosure title="高级：映射 JSON（含分页 paging、固定参数 defaults）" defaultOpen={invalid}>
            <Field label="医学动作映射 JSON"><textarea className="code-input" rows={10} spellCheck={false} value={actionsText} onChange={e => setActionsText(e.target.value)} /></Field>
            {invalid && <p className="form-error">医学动作映射须使用有效的 JSON。</p>}
            <p className="muted">分页示例：<code>{'"paging": {"param": "page", "nextPath": ["next"], "maxPages": 5}'}</code></p>
          </Disclosure>
        </>}

        {step === 2 && <>
          {opSelect}
          <div className="grid-2">
            {[['query', '检索词', 300], ['pmid', 'PMID', 12], ['nct', 'NCT', 12], ['from', '开始日期'], ['through', '结束日期']].map(([name, label, max]) =>
              <Input key={name} label={label} type={max ? 'text' : 'date'} maxLength={max} value={query[name]} onChange={e => setQuery({ ...query, [name]: e.target.value })} />)}
          </div>
          <div><Button icon="flask" disabled={Boolean(busy)} onClick={runProbe}>{busy === 'probe' ? '正在试检…' : '试检并预览返回'}</Button></div>
          <div aria-live="polite" className="space-y-3">
            {busy === 'probe' && <div className="skeleton h-24" />}
            {probe && <div key={probe.stamp} className="space-y-3">
              <p className="flex flex-wrap items-center gap-2"><Badge dot tone={probe.passed ? 'ok' : 'danger'}>{probe.passed ? '达到契约' : '未达到契约'}</Badge>{probe.problem}</p>
              {!probe.passed && operation === 'article' && <Callout tone="warn">供应商无法按 PMID 返回可定位段落时，请取消 article 映射并开启公开通道兜底。</Callout>}
              {probe.data && <Disclosure title="工作台解析结果" defaultOpen><JsonView value={probe.data} /></Disclosure>}
              {probe.preview && <Disclosure title="上游原始返回" defaultOpen={!probe.passed}><JsonView value={String(probe.preview)} /></Disclosure>}
              {fields.length > 0 && mapping && <Disclosure title="映射返回字段" defaultOpen={!probe.passed}>
                <MappingFields operation={operation} fields={fields} mapping={mapping} onApply={next => guard(() => writeAction(next))} /></Disclosure>}
            </div>}
          </div>
        </>}
      </div>
      {error && <p className="form-error mt-4" role="alert">{error}</p>}
      <div className="mt-6 flex flex-wrap gap-2 border-t border-line pt-4">
        {step > 0 && <Button icon="left" onClick={() => setStep(step - 1)}>上一步</Button>}
        {step < 2 && <Button iconRight="right" onClick={() => setStep(step + 1)}>下一步</Button>}
        <Button variant="ghost" className="ml-auto" onClick={onCancel}>取消</Button>
        <Button type="submit" variant="primary" disabled={Boolean(busy)}>保存服务</Button>
      </div>
    </form>
  )
}

function MappingFields({ operation, fields, mapping, onApply }) {
  const contract = contracts[operation]
  const root = mapping.resultPath || []
  const absolute = path => Array.isArray(path) ? [...root, ...path] : undefined
  const leaves = fields.filter(field => field.type !== 'array')
  const arrays = fields.filter(field => field.type === 'array')
  const existing = mapping.resultFields || {}
  const list = contract.list && (absolute(existing[contract.list]?.items) || (arrays.find(field => field.path.at(-1) === contract.list) || arrays[0])?.path)
  const inner = list ? leaves.filter(field => within(field.path, [...list, 0])) : []
  const outer = list ? leaves.filter(field => !within(field.path, list)) : leaves
  const rows = [
    ...contract.top.map(name => [name, name, outer, absolute(existing[name]) || guess(name, outer)?.path]),
    ...(contract.list ? [[contract.list, `${contract.list} 列表`, arrays, list]] : []),
    ...(contract.item || []).map(name => {
      const prior = existing[contract.list]?.fields?.[name]
      return [`${contract.list}.${name}`, `${contract.list}.${name}`, leaves.filter(field => field.path.includes(0)),
        list && Array.isArray(prior) ? [...list, 0, ...prior] : guess(name, inner)?.path]
    })
  ]
  const [picked, setPicked] = useState(() => Object.fromEntries(rows.map(([name, , candidates, chosen]) =>
    [name, chosen && candidates.some(field => key(field.path) === key(chosen)) ? key(chosen) : ''])))
  const [complete, setComplete] = useState(existing.complete?.value === true)
  const [status, setStatus] = useState(null)

  function apply() {
    try {
      const pick = name => picked[name] ? JSON.parse(picked[name]) : undefined
      const resultFields = {}
      for (const name of contract.top) if (pick(name)) resultFields[name] = pick(name)
      if (contract.list) {
        const items = pick(contract.list)
        if (!items) throw new Error(`请选择 ${contract.list} 列表。`)
        const innerFields = {}
        for (const name of contract.item) {
          const path = pick(`${contract.list}.${name}`)
          if (!path) continue
          if (!within(path, [...items, 0])) throw new Error(`${contract.list}.${name} 须选择所选列表内的字段。`)
          innerFields[name] = path.slice(items.length + 1)
        }
        resultFields[contract.list] = { items, fields: innerFields }
        if (contract.list === 'records') {
          const flag = fields.find(field => field.type === 'boolean' && field.path.at(-1) === 'complete')
          resultFields.complete = complete ? { value: true } : flag ? flag.path : { value: false }
        }
      }
      const { resultPath, ...rest } = mapping
      onApply({ ...rest, resultFields })
      setStatus({ text: '映射已写入，请再次试检确认。' })
    } catch (error) { setStatus({ error: error.message }) }
  }

  return (
    <div className="stack">
      <div className="grid-2">{rows.map(([name, label, candidates]) => (
        <Select key={name} label={label} value={picked[name]} onChange={e => setPicked({ ...picked, [name]: e.target.value })}
          options={[['', '不映射'], ...candidates.map(field => [key(field.path), `${show(field.path)}${field.sample ? ` = ${field.sample.slice(0, 40)}` : ''}`])]} />
      ))}</div>
      {contract.list === 'records' && <Check label="上游一次返回全部结果（视为完整覆盖）" checked={complete} onChange={e => setComplete(e.target.checked)} />}
      <div className="flex items-center gap-3"><Button size="sm" onClick={apply}>应用字段映射</Button>
        {status && <span role="status" className={status.error ? 'text-[13px] text-danger' : 'text-[13px] text-ok'}>{status.error || status.text}</span>}</div>
    </div>
  )
}
