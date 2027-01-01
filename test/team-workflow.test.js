import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openAccounts } from '../app/accounts.js'
import { publishedResults } from '../app/evidence.js'
import { createServer } from '../app/server.js'
import { openWorkspace } from '../app/store.js'

test('补检回到原事件，签发后追溯勘误，复核修订同步到有效证据', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'medical-review-'))
  const path = join(dir, 'workbench.sqlite')
  const password = 'review-team-test-01'
  const owners = { analyst: 'analyst', backup: 'analyst', reviewer: 'reviewer', signer: 'signer' }
  let db
  let server
  let origin
  const cookies = {}
  const stop = async () => {
    if (!server) return
    await new Promise(resolve => server.close(resolve))
    db.close()
    server = undefined
  }
  t.after(async () => {
    await stop()
    await rm(dir, { recursive: true, force: true })
  })
  const boot = async (seed = false) => {
    db = openWorkspace(path, { seedHistorical: seed })
    const accounts = await openAccounts(db, password)
    if (seed) {
      for (const [username, role] of Object.entries(owners)) await accounts.add({ username, name: username, role, password })
    }
    server = createServer(db, undefined, accounts).listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = `http://127.0.0.1:${server.address().port}`
  }
  const request = (route, who, body) => fetch(origin + route, {
    method: body ? 'POST' : 'GET',
    headers: { ...body && { 'Content-Type': 'application/json' }, ...who && { cookie: cookies[who] } },
    body: body && JSON.stringify(body)
  })
  const send = async (route, who, body, status = 200) => {
    const event = route.match(/^\/api\/events\/([^/]+)\/(?:review|supplement)$/)
    if (event && body.expectedVersion === undefined) {
      const detail = await (await request(`/api/events/${event[1]}`, who)).json()
      body = { expectedVersion: detail.version, ...body }
    }
    const response = await request(route, who, body)
    const data = await response.json()
    assert.equal(response.status, status, JSON.stringify(data))
    return data
  }
  const lookup = id => send(`/api/events/${id}`, 'reviewer')
  const select = 'select-kidney'
  const flaura = 'flaura-os-final'
  const context = 'flaura-context'
  const review = (id, body, status) => send(`/api/events/${id}/review`, 'reviewer', {
    reason: '已核对研究和出处。', ...body
  }, status)
  const sign = async (id, status = 201) => send('/api/briefs', 'signer', {
    items: [{ id, version: (await lookup(id)).version }]
  }, status)
  const compare = () => publishedResults(db, {
    study: 'NCT02296125', origin: 'historical', through: '2020-01-01'
  }).find(event => event.after.endpoint === '总生存期（OS）')?.after

  await boot(true)
  const original = JSON.parse(db.prepare('SELECT data FROM events WHERE id = ?').get(flaura).data)
  db.prepare('INSERT INTO events (id, data) VALUES (?, ?)').run(context, JSON.stringify({
    ...original, id: context, title: 'FLAURA 最终论文的分析设计',
    after: { ...original.after, id: context, endpoint: '研究设计', interval: '' }
  }))
  for (const username of Object.keys(owners)) {
    const login = await request('/api/login', undefined, { username, password })
    assert.equal(login.status, 200)
    cookies[username] = login.headers.get('set-cookie').split(';')[0]
  }

  const assignment = {
    status: 'needs_evidence', reasonCode: 'missing_source',
    assignee: 'analyst', dueDate: '2027-01-08', question: '核对 SELECT 图 1 的多重性脚注。'
  }
  const supplement = `/api/events/${select}/supplement`
  await review(select, { ...assignment, assignee: 'signer' }, 400)
  await review(select, assignment)
  const progress = { checked: 'SELECT 论文摘要', reply: '摘要没有说明多重性。' }
  await send(supplement, 'backup', progress, 403)
  assert.equal((await send(supplement, 'analyst', progress)).resubmitted, false)
  await review(select, { status: 'approved' }, 409)
  await sign(select, 409)
  await stop()
  await boot()
  let selectEvent = await lookup(select)
  assert.equal(selectEvent.supplement.assignee, 'analyst')
  assert.equal(selectEvent.supplementReplies[0].checked, progress.checked)
  const figure = {
    title: 'SELECT 肾脏分析图注', identifier: 'PMID 38796653', version: '2024-05-25',
    location: '图 1 脚注', url: 'https://pubmed.ncbi.nlm.nih.gov/38796653/#figures',
    text: '图注说明 P 值未经多重性调整。'
  }
  const reply = { checked: 'SELECT 图 1', reply: '已核对图注。', material: figure }
  assert.equal((await send(supplement, 'analyst', reply)).resubmitted, true)
  await send(supplement, 'analyst', reply, 409)
  assert.equal((await lookup(select)).status, 'pending')
  await review(select, { ...assignment, question: '再次核对引用位置。' })
  await send(supplement, 'analyst', reply)
  await review(select, {
    status: 'revised', reasonCode: 'overstated', conclusion: '新增肾脏复合终点，P 值未经多重性调整。',
    boundary: '按图 1 脚注作描述性解读。'
  })
  const selectBrief = await sign(select)
  selectEvent = await lookup(select)
  assert.ok(selectEvent.supplement.closedAt)
  assert.equal(selectEvent.history.filter(entry => entry.assignment).length, 2)
  assert.equal(selectEvent.supplementReplies.length, 3)
  const selectReport = await (await request(`/api/briefs/${selectBrief.id}.md`, 'signer')).text()
  assert.match(selectReport, /图 1 脚注.*版本 2024-05-25/)

  await review(flaura, { status: 'approved' })
  const old = await sign(flaura)
  await review(context, { status: 'approved' })
  await sign(context)
  assert.equal(compare().interval, '95.05% CI 0.64–1.00')
  const erratum = {
    title: 'FLAURA 工程演练勘误', identifier: 'FIXTURE-01', version: '2020-01-01',
    location: '测试勘误正文', url: 'https://example.org/medical-intelligence/erratum',
    text: '构造数据，仅用于测试。修订后的区间为 95.05% CI 0.65–1.00。'
  }
  const registration = { sourceId: 'flaura-final', material: erratum, note: '模拟勘误，检查对置信区间的影响。' }
  await send('/api/corrections', 'signer', registration, 403)
  const correction = await send('/api/corrections', 'analyst', registration, 201)
  assert.equal(correction.targets, 2)
  const assessment = id => `/api/corrections/${correction.id}/events/${id}`
  await send(assessment(context), 'reviewer', { decision: 'unaffected', reason: '该条只引用研究设计。' })
  assert.equal(compare().interval, '95.05% CI 0.64–1.00')
  const { replacementId } = await send(assessment(flaura), 'reviewer', {
    decision: 'affected', reason: '原简报采用了需更正的区间。'
  })
  assert.equal(compare(), undefined)
  await review(replacementId, { status: 'approved' }, 409)
  const replacement = await lookup(replacementId)
  const revision = {
    status: 'revised', reasonCode: 'numeric_error', conclusion: '按勘误采用修订后的区间。'
  }
  const edit = { side: 'after', field: 'interval', sourceId: replacement.correction.sourceId, value: '95.05% CI 0.65–1.00' }
  await review(replacementId, { ...revision, edits: [{ ...edit, sourceId: 'select-main' }] }, 409)
  await review(replacementId, { ...revision, edits: [edit] })
  assert.equal((await lookup(replacementId)).after.interval, edit.value)
  const updated = await sign(replacementId)
  await stop()
  await boot()

  const { feedback } = await send('/api/workspace/summary', 'reviewer')
  const oldBrief = await send(`/api/briefs/${old.id}`, 'reviewer')
  const evidence = await send('/api/evidence', 'reviewer')
  const trace = await send(`/api/corrections/${correction.id}`, 'reviewer')
  assert.equal(oldBrief.items[0].after.interval, '95.05% CI 0.64–1.00')
  assert.equal(oldBrief.corrections[0].replacementBriefId, updated.id)
  assert.equal(evidence.items.find(row => row.briefId === updated.id).interval, edit.value)
  assert.equal(trace.targets.find(target => target.eventId === context).decision, 'unaffected')
  assert.equal(feedback.missing_source, 2)
  assert.equal(feedback.overstated, 1)
  assert.equal(feedback.numeric_error, 1)
  assert.equal(compare().interval, edit.value)
  assert.match(await (await request(`/api/briefs/${old.id}.md`, 'signer')).text(), /0\.64–1\.00[\s\S]*更正简报/)
  assert.match(await (await request(`/api/briefs/${updated.id}.md`, 'signer')).text(), /0\.65–1\.00[\s\S]*测试勘误正文/)
})
