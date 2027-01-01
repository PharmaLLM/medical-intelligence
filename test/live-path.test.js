import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai'
import { backupWorkspace } from '../app/backup.js'
import { openMedicalHarness } from '../app/harness.js'
import { medicalSources, probeMcpAction } from '../app/medical-mcp.js'
import { highlightRanges, locateField, locateFootnote } from '../app/public/locate.js'
import { readPubmedArticle, searchPubmed } from '../app/pubmed.js'
import { createReplayHttpServer } from '../app/replay-mcp.js'
import { createServer, nextDuty } from '../app/server.js'
import { openWorkspace } from '../app/store.js'

const study = 'NCT03574597'
const window = { from: '2025-03-01', through: '2025-03-31' }
const material = { title: '主论文', identifier: 'PMID 1', version: '2025-01-01', location: '摘要', url: 'https://example.org/a', text: 'HR 0.80' }

const reply = value => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) }
}

function fakeSources(world) {
  return async url => {
    const address = new URL(url)
    if (world.down) return { ok: false, status: 403 }
    const ids = Object.keys(world.papers)
    if (address.pathname.endsWith('esearch.fcgi')) return reply({ esearchresult: { count: String(ids.length), idlist: ids } })
    if (address.pathname.endsWith('esummary.fcgi')) {
      return reply({ result: Object.fromEntries(ids.map(id => [id, { title: `Paper ${id}`, sortpubdate: '2025/03/10 00:00' }])) })
    }
    if (address.pathname.endsWith('efetch.fcgi')) {
      const id = address.searchParams.get('id')
      const paper = world.papers[id]
      return reply(`<PubmedArticle><PMID Version="1">${id}</PMID><PubDate><Year>2025</Year><Month>Mar</Month><Day>10</Day></PubDate>
        <ArticleTitle>Paper ${id}</ArticleTitle><Abstract><AbstractText Label="RESULTS">${paper.text}</AbstractText></Abstract>
        ${paper.nct ? `<DataBankList><DataBank><AccessionNumber>${paper.nct}</AccessionNumber></DataBank></DataBankList>` : ''}</PubmedArticle>`)
    }
    return reply({ protocolSection: {
      identificationModule: { nctId: study, officialTitle: 'SELECT' },
      statusModule: { overallStatus: 'COMPLETED', lastUpdatePostDateStruct: { date: '2025-01-01' } }
    } })
  }
}

function scriptedModel(world) {
  return ({ messages }) => {
    const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n')
    const results = Object.fromEntries(messages.filter(message => message.role === 'toolResult').map(message => {
      const text = message.content.find(part => part.type === 'text')?.text || '{}'
      return [message.toolName, JSON.parse(text.replace(/^\[外部资料\]\n|\n\[\/外部资料\]$/g, ''))]
    }))
    world.contexts.push({ read: Boolean(results.read_article), system })
    const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' })
    if (!results.find_literature) return call('find_literature', { query: 'semaglutide' })
    const hit = results.find_literature.data?.records.find(row => !row.handled)
    if (!hit) return fauxAssistantMessage('没有新论文。')
    if (!results.read_article) return call('read_article', { pmid: hit.pmid })
    if (results.read_article.identity) return fauxAssistantMessage('研究身份待核实。')
    if (!results.read_trial) return call('read_trial', {})
    if (results.submit_evidence_candidate) return fauxAssistantMessage('候选未通过。')
    return call('submit_evidence_candidate', {
      pmid: hit.pmid, analysis: '主要分析', endpoint: '肾脏复合终点', stage: '主要分析', analysisSet: '全部随机人群',
      arms: [{ name: '试验组', value: '1.8%' }, { name: '对照组', value: '2.2%' }],
      effect: { type: 'HR', estimate: '0.78', ciLevel: '95', lower: '0.63', upper: '0.96' },
      p: { operator: '=', value: '0.02' },
      fieldCitations: { endpoint: 'results', arms: 'results', effect: 'results', 'p.value': 'results' },
      boundary: '仅依据摘要。'
    })
  }
}

async function boot(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'mi-live-'))
  const db = openWorkspace(join(dir, 'workbench.sqlite'), { seedHistorical: false })
  const harness = await openMedicalHarness(db, { path: join(dir, 'workbench.sqlite.pi.sqlite'), ...options })
  const server = createServer(db, harness).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await harness.close()
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const raw = (path, body, method = body ? 'POST' : 'GET') => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body)
  })
  const api = async (path, body, method) => {
    const response = await raw(path, body, method)
    const data = await response.json()
    assert.ok(response.ok, `${path} ${JSON.stringify(data)}`)
    return data
  }
  const settle = async id => {
    for (let i = 0; i < 200; i++) {
      const run = await api(`/api/agent/runs/${id}`)
      if (run.status !== 'running') return run
      await delay(50)
    }
    assert.fail('运行超时')
  }
  const run = async input => settle((await api('/api/agent/runs', input)).id)
  const publish = async id => {
    const event = await api(`/api/events/${id}`)
    const review = await api(`/api/events/${id}/review`, { status: 'approved', reviewer: '复核', reason: '已核对', expectedVersion: event.version })
    const brief = await api('/api/briefs', { items: [{ id, version: review.version }], signer: '签发' })
    return (await raw(`/api/briefs/${brief.id}.md`)).text()
  }
  return { api, raw, run, settle, publish, dir }
}

const abstract = 'Events occurred in 1.8% versus 2.2% (HR 0·78; 95% CI 0.63 to 0.96; P=.02).'

test('在线路径：多路检索、建立基线、身份补查、冲突比较与覆盖', async t => {
  const world = { papers: { 40000001: { text: abstract, nct: study } }, contexts: [] }
  const { api, raw, run, settle, publish } = await boot(t, { testModel: scriptedModel(world), publicOptions: { fetchImpl: fakeSources(world) } })
  const literature = async () => (await api('/api/coverage')).cards.find(card => card.study === study).sources[0]

  const trial = await api(`/api/tasks/${study}/trial-search`, window)
  assert.deepEqual(trial.paths.map(path => path.path), ['研究追踪', '未解问题', '人群与干预', '任务检索'])
  assert.equal(trial.positives[0].passed, false)

  const first = await run({ taskCardId: study, ...window })
  assert.equal(first.status, 'ready', JSON.stringify(first))
  const event = await api(`/api/events/${first.eventId}`)
  assert.equal(event.type, '建立基线')
  assert.equal(event.origin, 'live')
  assert.ok(event.paths.includes('研究追踪'))
  assert.ok(event.missingFields.includes('P 值是否经过多重性调整'))
  assert.match(event.materialScope, /仅摘要/)
  const markdown = await publish(event.id)
  assert.match(markdown, /建立 SELECT 的证据基线/)
  assert.match(markdown, /## 覆盖/)
  const [task] = (await api('/api/evidence')).tasks
  assert.equal(task.kind, '材料待提取')
  await api(`/api/followups/${task.id}`, { close: true, note: '已补齐' }, 'PATCH')
  assert.equal((await api('/api/workspace/owner')).tasks.length, 0)

  assert.equal((await run({ taskCardId: study, ...window })).outcome, 'all_handled')

  world.papers[40000002] = { text: abstract }
  world.contexts.length = 0
  const second = await run({ taskCardId: study, ...window })
  assert.equal(second.outcome, 'identity')
  assert.equal(second.unverified[0].pmid, '40000002')
  const next = await api(`/api/agent/runs/${second.id}/identity`, { pmid: '40000002', url: 'https://example.org/full', location: 'Methods', note: '全文载明登记号' })
  const focused = await settle(next.runId)
  assert.equal(focused.status, 'ready', JSON.stringify(focused))
  assert.equal(focused.trigger, 'focused')
  assert.ok(world.contexts.filter(item => !item.read).every(item => !item.system.includes('"baselines"')))
  assert.ok(world.contexts.some(item => item.read && item.system.includes('"baselines"')))
  const followOn = await api(`/api/events/${focused.eventId}`)
  assert.equal(followOn.relation, '同一终点的新材料版本')
  assert.ok(followOn.after.sources.some(id => id.endsWith('-identity')))
  assert.equal((await literature()).lastRunId, second.id)

  world.papers = {}
  const quiet = await run({ taskCardId: study, ...window })
  assert.equal(quiet.status, 'observed')
  assert.equal((await literature()).status, '零命中')

  world.down = true
  const failed = await run({ taskCardId: study, from: '2025-04-01', through: '2025-04-30' })
  assert.equal(failed.outcome, 'source_failed')
  const row = await literature()
  assert.equal(row.status, '失败')
  assert.equal(row.gap, '2025-04-01 至 2025-04-30')
  assert.equal(row.lastCompleteThrough, '2025-03-31')
  const record = await api('/api/briefs', { items: [], coverageOnly: true, signer: '签发' })
  const text = await (await raw(`/api/briefs/${record.id}.md`)).text()
  assert.match(text, /未覆盖时段 2025-04-01 至 2025-04-30/)
  assert.match(text, /不能据此判断本期无变化/)
  assert.ok((await api('/api/workspace/owner')).failed.some(item => item.id === failed.id))
})

test('确认基线参与比较，同分析数字不一致标为来源冲突', async t => {
  const world = { papers: { 40000003: { text: abstract, nct: study } }, contexts: [] }
  const { api, run } = await boot(t, { testModel: scriptedModel(world), publicOptions: { fetchImpl: fakeSources(world) } })
  const baseline = await api('/api/baselines', { study, date: '2025-01-01', endpoint: '肾脏复合终点', stage: '主要分析',
    analysisSet: '全部随机人群', leading: 'HR 0.70', result: '1.5%', material })
  assert.deepEqual((await api('/api/workspace/summary')).baselined, [study])
  const result = await run({ taskCardId: study, ...window })
  const event = await api(`/api/events/${result.eventId}`)
  assert.equal(event.type, '来源冲突')
  assert.equal(event.before.leading, 'HR 0.70')
  await api(`/api/baselines/${baseline.id}`, undefined, 'DELETE')
  assert.equal((await api('/api/baselines')).length, 0)
})

test('演练回归：字段定位、SELECT 不同终点、FLAURA 95.05%', async t => {
  const { api, run, publish, raw, dir } = await boot(t, { replayModel: true })
  const select = await api(`/api/events/${(await run({ taskCardId: study })).eventId}`)
  const source = locateField(select.after, 'result', select.sources)
  const text = select.sources[source].text
  const { marks } = highlightRanges(text, { field: 'result', text: select.after.result })
  assert.deepEqual(marks.map(([a, b]) => text.slice(a, b)), ['1.8%', '2.2%'])
  assert.ok(locateFootnote(select).endsWith('figure1'))
  const selectBrief = await publish(select.id)
  assert.match(selectBrief, /效应量不能直接比较/)
  assert.match(selectBrief, /## 需要决定的事项/)
  assert.ok(!selectBrief.split('## 附录')[0].includes('select-replay'))

  const flaura = await run({ taskCardId: 'NCT02296125' })
  assert.equal(flaura.task.from, '2019-11-01')
  const flauraBrief = await publish(flaura.eventId)
  assert.match(flauraBrief, /95\.05%/)
  assert.match(flauraBrief, /期中/)

  await api('/api/sources/import', { kind: 'regulator', completeness: 'index', record: {
    study, id: 'r1', publisher: 'FDA', title: '监管标题', date: '2024-05-01', url: 'https://example.org/r', location: '标题索引' } })
  const coverage = (await api('/api/coverage')).cards.find(card => card.study === study)
  assert.equal(coverage.sources.find(item => item.kind === 'regulator').status, '仅索引')

  const schedule = await api('/api/monitor/schedules', { kind: 'literature', taskCardId: study, cadence: 'weekly', at: '08:00', weekday: 1 })
  assert.equal(schedule.everyMinutes, 10080)
  assert.equal(new Date(schedule.nextAt).getUTCHours(), 0)

  const base = { week: 'W1', domain: '心血管' }
  await api('/api/pilot', { ...base, kind: 'week', controlMinutes: 100, assistedMinutes: 60 })
  await api('/api/pilot', { ...base, kind: 'event', title: '=cmd', assistedReported: true, agentFirst: true })
  await api('/api/pilot', { ...base, kind: 'miss', title: '漏检', failure: 'discovery', stage: 'search', critical: true })
  const { summary } = await api('/api/pilot')
  assert.equal(summary.savedMinutes, 40)
  assert.equal(summary.proactiveCatch, 1)
  assert.equal(summary.criticalMisses, 1)
  assert.match(await (await raw('/api/pilot.csv')).text(), /'=cmd/)
  assert.ok((await api('/api/audit')).some(item => item.action === '签发简报'))

  await mkdir(join(dir, 'materials'))
  await writeFile(join(dir, 'materials', 'a.txt'), 'a')
  const dbPath = join(dir, 'workbench.sqlite')
  const folder = await backupWorkspace({ dbPath, piPath: `${dbPath}.pi.sqlite`, materialsPath: join(dir, 'materials') })
  for (const name of ['workbench.sqlite', 'workbench.sqlite.pi.sqlite', 'materials/a.txt', 'README.txt']) assert.ok(existsSync(join(folder, name)))
})

test('PubMed 翻页、截断、迟收录与无摘要', async () => {
  const ids = ['1', '2', '3', '4', '5']
  const fetchImpl = async url => {
    const { pathname, searchParams } = new URL(url)
    if (pathname.endsWith('esearch.fcgi')) {
      const start = Number(searchParams.get('retstart'))
      return reply({ esearchresult: { count: '5', idlist: ids.slice(start, start + Number(searchParams.get('retmax'))) } })
    }
    if (pathname.endsWith('efetch.fcgi')) return reply('<PubmedArticle><PMID>1</PMID><PubDate><Year>2025</Year></PubDate></PubmedArticle>')
    return reply({ result: Object.fromEntries(ids.map(id => [id, { title: id, sortpubdate: '2025/01/10',
      history: [{ pubstatus: 'entrez', date: '2025/03/05 06:00' }] }])) })
  }
  const query = { query: 'x', ...window }
  const all = await searchPubmed(query, { fetchImpl, pageSize: 2 })
  assert.equal(all.pages, 3)
  assert.equal(all.complete, true)
  assert.equal(all.records.length, 5)
  const cut = await searchPubmed(query, { fetchImpl, pageSize: 2, maxRecords: 4 })
  assert.equal(cut.complete, false)
  assert.equal(cut.truncated, true)
  assert.equal(cut.total, 5)
  assert.equal((await searchPubmed({ ...query, dateRule: 'published' }, { fetchImpl })).records.length, 0)
  await assert.rejects(readPubmedArticle('1', { fetchImpl }), /缺少可定位的摘要段落/)
})

test('MCP 试检判断契约，供应商失败时回落公开通道', async t => {
  const vendor = await createReplayHttpServer()
  t.after(() => vendor.close())
  const server = { id: 'vendor', label: 'V', url: vendor.url, enabled: true, headers: {},
    actions: { article: { tool: 'read_article' }, trial: { tool: 'read_article', params: { nct: 'pmid' } } } }
  assert.equal((await probeMcpAction(server, 'article', { pmid: '38796653' })).passed, true)
  const bad = await probeMcpAction(server, 'trial', { nct: '38796653' })
  assert.equal(bad.passed, false)
  assert.match(bad.problem, /契约/)
  assert.ok(bad.fields.some(field => field.type === 'array'))

  const world = { papers: {} }
  const sources = await medicalSources({ enabled: true, publicFallback: true, servers: [server] }, { publicOptions: { fetchImpl: fakeSources(world) } })
  t.after(() => sources.close())
  const result = await sources.call('trial', { nct: study })
  assert.equal(result.provider, 'public-sources')
  assert.equal(result.fallbackFrom.provider, 'vendor')
})

test('值班时间按任务卡时区计算', () => {
  const now = Date.parse('2026-12-30T04:00:00Z')
  assert.equal(new Date(nextDuty({ at: '08:00' }, 'Asia/Shanghai', now)).toISOString(), '2026-12-31T00:00:00.000Z')
  assert.equal(new Date(nextDuty({ at: '08:00', weekday: 1 }, 'Asia/Shanghai', now)).toISOString(), '2027-01-04T00:00:00.000Z')
})
