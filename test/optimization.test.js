import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { getRun, listRuns } from '../app/agent-store.js'
import { createMonitor } from '../app/monitor.js'
import { openMedicalHarness } from '../app/harness.js'
import { openAccounts } from '../app/accounts.js'
import { saveCandidate } from '../app/candidate.js'
import { saveDisclosure } from '../app/disclosures.js'
import { createServer } from '../app/server.js'
import { getEvent, insertEvent, listEvidence, openWorkspace, publishBrief, recordReview } from '../app/store.js'

test('复核版本拦截并发提交，撤回及在途勘误留痕，二次勘误追到新签发版本', async t => {
  const db = openWorkspace(':memory:')
  const accounts = await openAccounts(db, 'local-test-password')
  for (const role of ['reviewer', 'analyst', 'signer']) {
    await accounts.add({ username: role, role, name: role, password: 'local-test-password' })
  }
  const request = await serve(t, db, accounts)
  const cookies = {}
  for (const role of ['reviewer', 'analyst', 'signer']) {
    const login = await request('/api/login', 'POST', { username: role, password: 'local-test-password' })
    cookies[role] = login.headers.get('set-cookie').split(';')[0]
  }
  const send = (path, role, body) => request(path, body ? 'POST' : 'GET', body, cookies[role])
  const id = 'flaura-os-final'
  const route = `/api/events/${id}`
  const version = async () => (await (await send(route, 'reviewer')).json()).version
  const review = (eventRoute, body) => send(`${eventRoute}/review`, 'reviewer', {
    status: 'approved', reason: '核对记录', ...body
  })
  const decision = { expectedVersion: 1 }
  const raced = await Promise.all([review(route, decision), review(route, decision)])
  assert.deepEqual(raced.map(item => item.status).sort(), [200, 409])
  const withdrawal = { expectedVersion: 2, reason: '补核出处' }
  assert.equal((await send(`${route}/withdraw`, 'analyst', withdrawal)).status, 403)
  assert.equal((await send(`${route}/withdraw`, 'reviewer', withdrawal)).status, 200)
  assert.equal((await review(route, { expectedVersion: await version() })).status, 200)

  const preview = { id, version: await version() }
  const correction = {
    sourceId: 'flaura-final', note: '模拟勘误', material: {
      title: '合成勘误', url: 'https://example.org/erratum', identifier: 'fix-1',
      version: '1', location: '摘录', text: '合成材料，用于验证流程。'
    }
  }
  const filed = await (await send('/api/corrections', 'analyst', correction)).json()
  assert.equal(filed.inFlight, 1)
  const reopened = await (await send(route, 'reviewer')).json()
  assert.equal(reopened.status, 'pending')
  assert.deepEqual(reopened.history.map(item => item.status), ['reopened', 'approved', 'withdrawn', 'approved'])
  assert.equal((await send('/api/briefs', 'signer', { items: [{ id, version: reopened.version }] })).status, 409)
  assert.equal((await review(route, { expectedVersion: reopened.version, minutes: 3 })).status, 200)
  assert.equal((await send('/api/briefs', 'signer', { items: [preview] })).status, 409)
  assert.equal((await send('/api/briefs', 'signer', { items: [{ id, version: await version() }], minutes: 2 })).status, 201)

  const first = await (await send('/api/corrections', 'analyst', correction)).json()
  const { replacementId } = await (await send(`/api/corrections/${first.id}/events/${id}`, 'reviewer', {
    decision: 'affected', reason: '签发后确认受影响'
  })).json()
  assert.equal((await review(`/api/events/${replacementId}`, {
    expectedVersion: 1, status: 'revised', reasonCode: 'numeric_error', conclusion: '按证据改写'
  })).status, 200)
  assert.equal((await send('/api/briefs', 'signer', { items: [{ id: replacementId, version: 2 }] })).status, 201)
  const second = await (await send('/api/corrections', 'analyst', correction)).json()
  const detail = await (await send(`/api/corrections/${second.id}`, 'analyst')).json()
  assert.deepEqual(detail.targets.map(item => item.eventId), [replacementId])
  assert.equal((await request('/api/health')).headers.get('x-content-type-options'), 'nosniff')
  for (let attempt = 0; attempt < 12; attempt++) {
    assert.equal((await request('/api/login', 'POST', { username: 'analyst', password: 'wrong-password' })).status, 401)
  }
  assert.equal((await request('/api/login', 'POST', { username: 'analyst', password: 'local-test-password' })).status, 429)
  assert.equal((await request('/api/login', 'POST', { username: 'reviewer', password: 'local-test-password' })).status, 200)
})

test('任务卡替换范围保留版本，跨来源基线与第三领域分母、时间窗均可追溯', async t => {
  const db = openWorkspace(':memory:', { seedHistorical: false })
  const request = await serve(t, db)
  const study = 'NCT99000001'
  const response = await request('/api/tasks', 'POST', {
    study, name: '合成量表研究', domain: '皮肤免疫', question: '核对量表应答率', keywords: 'synthetic responder',
    endpoints: ['量表应答率'], priorityRules: { 量表应答率: '当日核实' }
  })
  assert.equal(response.status, 201)
  const card = await response.json()
  const patched = await request(`/api/tasks/${card.id}`, 'PATCH', { question: '分别核对 12 周和 24 周' })
  assert.equal((await patched.json()).version, 2)
  const old = await (await request(`/api/tasks/${card.id}?version=1`)).json()
  assert.equal(old.question, card.question)
  const task = { ...card, taskCardId: card.id, taskCardVersion: card.version }
  const run = { id: 'third-fixture', mode: 'live', task }
  const makeSample = (pmid, date, week, n) => ({
    args: {
      pmid, analysis: `第 ${week} 周分析`, endpoint: '量表应答率', stage: '固定时点分析', analysisSet: 'ITT',
      timepoint: `第 ${week} 周`, measureVersion: 'v2', arms: [{ name: 'A', n, N: 100 }, { name: 'B', n: 10, N: 101 }],
      fieldCitations: { endpoint: 'method', timepoint: 'method', measureVersion: 'method', arms: 'result' },
      boundary: '留出合成数据，独立记录观察窗。'
    },
    calls: [
      { operation: 'article', at: date + 'T10:00:00.000Z', result: { data: { pmid, date, title: 'synthetic', sections: [
        { id: 'method', location: 'Methods', anchor: 'abstract', text: `${study} 第 ${week} 周，量表 v2。` },
        { id: 'result', location: 'Results', anchor: 'abstract', text: `A: ${n}/100; B: 10/101` }
      ] } } },
      { operation: 'trial', result: { data: { nct: study, title: 'synthetic', design: 'double blind',
        population: 'test', arms: 'A and B', version: 'v1' } } }
    ]
  })
  const twelve = makeSample('99001', '2025-01-01', 12, 25)
  const supplied = saveCandidate(db, { ...run, mode: 'manual' }, twelve.args, twelve.calls)
  assert.equal(supplied.state, 'ok', supplied.error)
  const id = supplied.eventId
  recordReview(db, id, { status: 'approved', reviewer: '复核人', reason: '测试', expectedVersion: 1 })
  publishBrief(db, { items: [{ id, version: 2 }], signer: '签发人' })

  const next = makeSample('99002', '2025-02-01', 12, 26)
  const same = getEvent(db, saveCandidate(db, run, next.args, next.calls).eventId)
  assert.equal(same.before.id, id)
  assert.equal(same.priority, '当日核实')
  assert.match(same.after.result, /26\/100 A/)
  assert.equal(same.after.interval, '')
  assert.equal(same.taskCardVersion, 1)
  assert.ok(same.before.sources.every(key => same.sources[key]))

  const twentyFour = makeSample('99003', '2025-03-01', 24, 33)
  const later = getEvent(db, saveCandidate(db, run, twentyFour.args, twentyFour.calls).eventId)
  assert.equal(later.relation, '同一终点的不同观察窗')
  assert.equal(later.background, true)
  assert.equal(later.after.structured.arms[0].N, 100)
  assert.equal(later.after.measureVersion, 'v2')
  assert.equal(saveCandidate(db, run, { ...twentyFour.args, timepoint: '第 52 周' }, twentyFour.calls).state, 'failed')
})

test('520 条事件分页、详情和试点首报归因', async t => {
  const db = openWorkspace(':memory:', { seedHistorical: false })
  const request = await serve(t, db)
  const study = 'NCT03574597'
  const base = { study, date: '2025-01-01', before: { sources: [] }, after: { sources: [] } }
  db.exec('BEGIN')
  for (let index = 0; index < 520; index++) {
    insertEvent(db, { ...base, id: `fixture-${index}`, title: `测试事件 ${index}`,
      priority: index === 300 ? '当日核实' : '周审', evidence: { large: { text: 'x'.repeat(6000) } } })
  }
  db.exec('COMMIT')
  const first = await (await request('/api/events?status=pending&domain=心血管代谢&limit=20')).json()
  const second = await (await request('/api/events?limit=20&page=2')).json()
  assert.equal(first.total, 520)
  assert.equal(first.items[0].id, 'fixture-300')
  assert.equal(first.items.length, 20)
  assert.equal(first.items.some(item => second.items.some(other => other.id === item.id)), false)
  assert.ok(JSON.stringify(first).length < 10_000)
  const detail = await (await request('/api/events/fixture-300')).json()
  assert.equal(detail.evidence.large.text.length, 6000)
  const summary = await (await request('/api/workspace/summary')).json()
  assert.equal(summary.counts.pending, 520)
  assert.equal(summary.events, undefined)
  const record = {
    id: 'pilot-example', study, date: '2025-01-02', publisher: 'fixture',
    title: '计量验证', url: 'https://example.org/pilot', location: '摘录', text: '合成材料'
  }
  const hit = saveDisclosure(db, 'meeting', record, {
    origin: 'live', provider: 'fixture', firstHitAt: '2025-01-02T08:00:00.000Z'
  })
  const human = saveDisclosure(db, 'meeting', record, {
    origin: 'manual', actor: 'analyst', humanDiscoveredAt: '2025-01-02T09:00:00.000Z'
  })
  assert.equal(human.id, hit.id)
  assert.equal(human.reused, true)
  const timed = getEvent(db, human.id)
  assert.equal(timed.discoverySource, 'human_first')
  assert.ok(timed.firstHitAt < timed.humanDiscoveredAt && timed.humanDiscoveredAt < timed.firstSurfacedAt)
  recordReview(db, timed.id, { expectedVersion: timed.version, status: 'approved', reviewer: '测试', reason: '测试', minutes: 4 })
  publishBrief(db, { items: [{ id: timed.id, version: timed.version + 1 }], signer: '测试', minutes: 6 })
  const today = new Date().toISOString().slice(0, 10)
  const metrics = await (await request(`/api/metrics/pilot?from=${today}&through=${today}&domain=心血管代谢`)).json()
  assert.equal(metrics.eventCount, 521)
  assert.equal(metrics.humanFirstCount, 1)
  assert.equal(metrics.proactiveCount, 0)
  assert.deepEqual(metrics.work.map(item => [item.step, item.minutes]), [['publish', 6], ['review', 4]])
  assert.equal(metrics.events.find(item => item.id === hit.id).agentFirst, false)
})

test('补检联动创建定向运行，只把核查建议写回原事件', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mi-followup-'))
  const db = openWorkspace(':memory:', { seedHistorical: false })
  const harness = await openMedicalHarness(db, { path: join(dir, 'pi.sqlite'), replayModel: true })
  const accounts = await openAccounts(db, 'local-test-password')
  for (const role of ['reviewer', 'analyst']) {
    await accounts.add({ username: role, role, name: role, password: 'local-test-password' })
  }
  const request = await serve(t, db, accounts, harness, dir)
  const cookies = {}
  for (const role of ['reviewer', 'analyst']) {
    const login = await request('/api/login', 'POST', { username: role, password: 'local-test-password' })
    cookies[role] = login.headers.get('set-cookie').split(';')[0]
  }
  const initial = await (await request('/api/agent/runs', 'POST', { taskCardId: 'NCT03574597' }, cookies.analyst)).json()
  const candidate = await waitForRun(request, initial.id, cookies.analyst)
  assert.equal(candidate.status, 'ready')
  const route = `/api/events/${candidate.eventId}`
  const review = await request(`${route}/review`, 'POST', {
    status: 'needs_evidence', reasonCode: 'missing_source', reason: '请复核多重性说明。',
    expectedVersion: 1, assignee: 'analyst', question: '核对结果与图注', dueDate: '2027-01-08'
  }, cookies.reviewer)
  assert.equal(review.status, 200)
  const supplement = await request(`${route}/supplement`, 'POST', {
    expectedVersion: 2, reply: '已取得图注与结果。', checked: '摘要及图注', recheck: true, minutes: 4,
    material: { title: '补检演练摘录', identifier: 'PMID 38796653', version: '2024-05-25',
      location: '摘要与图注', url: 'https://pubmed.ncbi.nlm.nih.gov/38796653/#figures',
      text: 'Kidney composite: 1.8% versus 2.2%, HR 0.78; 95% CI 0.63, 0.96; P = 0.02; not adjusted for multiplicity.' }
  }, cookies.analyst)
  assert.equal(supplement.status, 200)
  const { runId, sourceId } = await supplement.json()
  const result = await waitForRun(request, runId, cookies.analyst)
  assert.equal(result.status, 'ready', JSON.stringify(result.calls))
  assert.equal(result.trigger, 'supplement')
  assert.deepEqual(result.calls.filter(call => call.operation !== 'model').map(call => call.operation), ['candidate'])
  const event = await (await request(route, 'GET', undefined, cookies.reviewer)).json()
  assert.equal(event.status, 'pending')
  assert.equal(event.recheck.sourceId, sourceId)
  assert.equal(event.recheck.after.interval, '95% CI 0.63–0.96')
  assert.equal(event.after.structured.fieldCitations.effect, 'results')
  assert.equal(event.recheck.after.structured.fieldCitations.effect, 'supplement')
  const originalCall = result.calls.find(call => call.operation === 'candidate')
  assert.equal(saveCandidate(db, getRun(db, runId), originalCall.args).reused, true)
  assert.equal(getEvent(db, event.id).version, event.version)
})

async function waitForRun(request, id, cookie) {
  for (let i = 0; i < 100; i++) {
    const run = await (await request(`/api/agent/runs/${id}`, 'GET', undefined, cookie)).json()
    if (run.status !== 'running') return run
    await delay(40)
  }
  assert.fail('运行未完成')
}

async function serve(t, db, accounts, harness, dir) {
  const server = createServer(db, harness, accounts).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await harness?.close()
    db.close()
    if (dir) await rm(dir, { recursive: true, force: true })
  })
  return (path, method = 'GET', body, cookie) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(cookie && { cookie }) },
    body: body && JSON.stringify(body)
  })
}

test('滚动排程重叠 7 天，登记换服务后沿用观察基线', async t => {
  const db = openWorkspace(':memory:', { seedHistorical: false })
  t.after(() => db.close())
  const nct = 'NCT03574597'
  const old = {
    nct, title: 'fixture', version: '1', updatedAt: '2025-01-11', status: 'active',
    design: 'randomized', population: 'fixture', arms: 'A and B',
    primaryOutcomes: 'Week 12', enrollment: '100', resultsPosted: ''
  }
  const sources = {
    mode: 'live',
    call: async () => ({
      state: 'ok', provider: 'replacement-registry', tool: 'trial',
      data: { ...old, version: '2', updatedAt: '2025-01-17',
        primaryOutcomes: 'Week 24', enrollment: '120', resultsPosted: 'true' }
    })
  }
  const monitor = createMonitor(db, sources)
  db.prepare('INSERT INTO registry_observations (scope, data) VALUES (?, ?)')
    .run(`live:${nct}`, JSON.stringify({ ...old, provider: 'previous-registry' }))
  const now = Date.parse('2025-01-18T12:00:00.000Z')
  db.prepare('INSERT INTO monitor_schedules (id, data) VALUES (?, ?)').run('fixture', JSON.stringify({
    id: 'fixture', enabled: true, mode: 'live', kind: 'registry',
    study: nct, taskCardId: nct, nextAt: now, startDay: '2025-01-01', lastCompleteThrough: '2025-01-17',
    everyMinutes: 0, lookbackDays: 7
  }))
  const runtime = { now: () => now, commit: work => work() }
  await monitor.task.definition.phases.monitor({ input: { id: 'fixture' } }, runtime, {})
  const run = listRuns(db)[0]
  assert.equal(run.task.from, '2025-01-10')
  assert.equal(run.task.through, '2025-01-18')
  const observations = db.prepare('SELECT * FROM registry_observations').all()
  assert.equal(observations.length, 1)
  assert.equal(observations[0].scope, `live:${nct}`)
  assert.equal(JSON.parse(observations[0].data).provider, 'replacement-registry')
  const event = getEvent(db, run.eventIds[0])
  assert.match(event.after.scope, /主要终点　Week 12 → Week 24/)
  assert.match(event.after.scope, /入组人数　100 → 120/)
  assert.match(event.after.scope, /结果发布　未提供 → true/)
})

test('任务卡停用时跳过排程并保留上次运行和覆盖日期', async t => {
  const db = openWorkspace(':memory:', { seedHistorical: false })
  t.after(() => db.close())
  const nct = 'NCT03574597'
  const monitor = createMonitor(db, { mode: 'replay', call: () => assert.fail('停用任务卡不应调用来源') })
  const now = Date.parse('2025-01-18T12:00:00.000Z')
  const lastRun = { lastRunId: 'previous-run', lastRunAt: '2025-01-17T12:00:00.000Z', lastCompleteThrough: '2025-01-17' }
  db.prepare(`UPDATE task_cards SET data = json_set(data, '$.active', json('false')) WHERE id = ?`).run(nct)
  db.prepare('INSERT INTO monitor_schedules (id, data) VALUES (?, ?)').run('inactive', JSON.stringify({
    id: 'inactive', enabled: true, mode: 'replay', kind: 'registry', taskCardId: nct, nextAt: now,
    everyMinutes: 1440, ...lastRun
  }))
  const runtime = { now: () => now, sleepUntil: at => at }
  assert.equal(await monitor.task.definition.phases.monitor({ input: { id: 'inactive' } }, runtime, {}), now + 86_400_000)
  const saved = JSON.parse(db.prepare('SELECT data FROM monitor_schedules WHERE id = ?').get('inactive').data)
  assert.deepEqual(
    { lastRunId: saved.lastRunId, lastRunAt: saved.lastRunAt, lastCompleteThrough: saved.lastCompleteThrough },
    lastRun
  )
})

test('纯脚注补检可联合已有依据通过核查，且证据库不跨页重复回放基线', async t => {
  const liveDb = openWorkspace(':memory:', { seedHistorical: false })
  const histDb = openWorkspace(':memory:', { seedHistorical: true })
  t.after(() => {
    liveDb.close()
    histDb.close()
  })
  assert.equal(listEvidence(liveDb, { page: 1, limit: 20 }).items.length, 0)
  assert.equal(listEvidence(histDb, { page: 2, limit: 20 }).items.length, 0)

  const existingId = 'existing-results'
  const endpointId = 'existing-endpoint'
  const supplementId = 'supplement-footnote'
  const eventId = 'followup-footnote-event'
  insertEvent(liveDb, {
    id: eventId, study: 'NCT03574597', date: '2024-05-25',
    before: { sources: [] },
    after: {
      id: eventId, study: 'NCT03574597', endpoint: '肾脏复合终点', stage: '预设肾脏结局分析',
      analysisSet: 'SELECT 试验人群', timepoint: '', measureVersion: '',
      sources: [existingId, endpointId, supplementId]
    },
    evidence: {
      [existingId]: { text: '1.8% versus 2.2%, hazard ratio 0.78; 95% CI 0.63, 0.96; P = 0.02.' },
      [endpointId]: { text: 'Prespecified kidney composite endpoint.' },
      [supplementId]: { text: 'P values are two-sided and were not adjusted for multiplicity.' }
    }
  })
  const saved = saveCandidate(liveDb, {
    id: 'recheck-footnote-run',
    followup: { eventId, sourceId: supplementId, expectedVersion: 1 }
  }, {
    analysis: '新增肾脏结局分析', endpoint: '肾脏复合终点', stage: '预设肾脏结局分析',
    analysisSet: 'SELECT 试验人群',
    arms: [{ name: '司美格鲁肽组', value: '1.8%' }, { name: '安慰剂组', value: '2.2%' }],
    effect: { type: 'HR', estimate: '0.78', ciLevel: '95', lower: '0.63', upper: '0.96' },
    p: { operator: '=', value: '0.02', adjustedForMultiplicity: false },
    fieldCitations: {
      endpoint: endpointId, arms: existingId, effect: existingId, 'p.value': existingId,
      'p.adjustedForMultiplicity': 'supplement'
    },
    boundary: '图 1 脚注确认未经多重性调整。'
  })
  assert.equal(saved.state, 'ok', saved.error)
  const updated = getEvent(liveDb, eventId)
  assert.equal(updated.recheck.after.sources.includes(supplementId), true)
  assert.equal(updated.recheck.after.sources.includes(existingId), true)
})
