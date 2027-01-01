import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openAccounts } from '../app/accounts.js'
import { openMedicalHarness } from '../app/harness.js'
import { createServer } from '../app/server.js'
import { openWorkspace } from '../app/store.js'

test('团队角色分工，并在重启后按计划采集会议和企业材料再复核签发', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'medical-team-'))
  const password = 'local-test-team-01'
  let server
  let db
  let agent
  const close = async () => {
    if (server) await new Promise(resolve => server.close(resolve))
    if (agent) await agent.close()
    db?.close()
    server = agent = db = undefined
  }
  t.after(async () => {
    await close()
    await rm(dir, { recursive: true, force: true })
  })
  const boot = async () => {
    db = openWorkspace(join(dir, 'workbench.sqlite'), { seedHistorical: false })
    const accounts = await openAccounts(db, password)
    agent = await openMedicalHarness(db, { path: join(dir, 'pi.sqlite'), replayModel: true })
    server = createServer(db, agent, accounts).listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  const call = (path, { method = 'GET', body, cookie } = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body)
  })
  const send = (path, body, cookie, method = 'POST') => call(path, { method, body, cookie })
  const read = async (path, cookie) => {
    const response = await call(path, { cookie })
    assert.ok(response.ok)
    return response.json()
  }
  const login = async username => {
    const response = await send('/api/login', { username, password })
    assert.equal(response.status, 200)
    const cookie = response.headers.get('set-cookie')
    assert.match(cookie, /HttpOnly.*SameSite=Strict/)
    return cookie.split(';')[0]
  }

  await boot()
  assert.equal((await call('/api/workspace/summary')).status, 401)
  const admin = await login('admin')
  for (const role of ['analyst', 'reviewer', 'signer']) {
    assert.equal((await send('/api/accounts', { username: role, password, name: role + '-verified', role }, admin)).status, 201)
  }
  const analyst = await login('analyst')
  const reviewer = await login('reviewer')
  const signer = await login('signer')
  const schedule = {
    taskCardId: 'NCT03574597', keywords: 'SELECT', from: '2023-08-01', through: '2023-11-30', lookbackDays: 7, everyMinutes: 1
  }
  assert.equal((await send('/api/monitor/schedules', { ...schedule, kind: 'meeting' }, reviewer)).status, 403)
  const startsAt = new Date(Date.now() + 1600).toISOString()
  const scheduled = await send('/api/monitor/schedules', { ...schedule, kind: 'meeting', startsAt }, analyst)
  assert.equal(scheduled.status, 201)
  const { id: scheduleId } = await scheduled.json()
  const tickBefore = await read('/api/monitor/schedules', analyst)
  assert.equal(tickBefore[0].lastRunId, undefined)
  await close()
  await delay(1650)
  await boot()

  let meeting
  for (let i = 0; i < 75 && !meeting?.lastRunId; i++) {
    meeting = (await read('/api/monitor/schedules', analyst)).find(row => row.id === scheduleId)
    if (!meeting?.lastRunId) await delay(40)
  }
  assert.ok(meeting.lastRunId)
  assert.equal(meeting.lastCompleteThrough, '2023-11-30')
  const collected = await read(`/api/agent/runs/${meeting.lastRunId}`, analyst)
  assert.equal(collected.sourceKind, 'meeting')
  assert.equal(collected.calls[0].result.tool, 'search_meetings')
  assert.ok(meeting.nextAt > Date.now())
  assert.equal((await send(`/api/monitor/schedules/${scheduleId}`, { enabled: false }, analyst, 'PATCH')).status, 200)

  const press = await send('/api/monitor/schedules', { ...schedule, kind: 'competitor', everyMinutes: 0 }, analyst)
  assert.equal(press.status, 201)
  const conferenceIndex = {
    kind: 'meeting', record: {
      id: 'local-index', study: 'NCT02296125', date: '2019-09-28', publisher: 'ESMO',
      title: 'FLAURA 会议摘要索引', location: '会议节目单', url: 'https://www.sciencedirect.com/science/article/pii/S0923753419604369'
    }
  }
  const imported = await send('/api/sources/import', conferenceIndex, analyst)
  assert.equal(imported.status, 201)
  const indexOnly = (await imported.json()).items[0]
  assert.equal(indexOnly.indexOnly, true)
  const review = { expectedVersion: 1, status: 'approved', reviewer: '冒名', reason: '核对材料出处及覆盖。' }
  assert.equal((await send(`/api/events/${indexOnly.id}/review`, review, reviewer)).status, 409)
  const duplicate = await send('/api/sources/import', conferenceIndex, analyst)
  assert.equal((await duplicate.json()).items[0].reused, true)

  let company
  for (let i = 0; i < 75 && !company; i++) {
    company = (await read('/api/events', reviewer)).items.find(event => event.title.includes('顶线结果'))
    if (!company) await delay(40)
  }
  assert.ok(company)
  const items = [company.id, ...collected.eventIds].map(id => ({ id, version: 1 }))
  assert.equal((await send('/api/briefs', { items }, signer)).status, 409)
  for (const item of items) {
    assert.equal((await send(`/api/events/${item.id}/review`, review, analyst)).status, 403)
    const saved = await send(`/api/events/${item.id}/review`, review, reviewer)
    assert.equal(saved.status, 200)
    item.version = (await saved.json()).version
  }
  assert.equal((await send('/api/briefs', { items }, reviewer)).status, 403)
  const signed = await send('/api/briefs', { items, signer: '冒名' }, signer)
  assert.equal(signed.status, 201)
  const { id: briefId } = await signed.json()
  const brief = await read(`/api/briefs/${briefId}`, reviewer)
  assert.equal(brief.signer, 'signer-verified')
  assert.equal(brief.signerId, 'signer')
  assert.equal(brief.items[0].review.reviewerId, 'reviewer')
  assert.equal((await call(`/api/briefs/${briefId}.md`)).status, 401)
  assert.match(await (await call(`/api/briefs/${briefId}.md`, { cookie: signer })).text(), /申办方.*披露/)
  assert.equal((await send('/api/accounts/analyst', { active: false }, admin, 'PATCH')).status, 200)
  assert.equal((await call('/api/workspace/summary', { cookie: analyst })).status, 401)
})
