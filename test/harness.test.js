import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openMedicalHarness } from '../app/harness.js'
import { createServer } from '../app/server.js'
import { openWorkspace } from '../app/store.js'

test('SELECT 通过 Pi 和离线 MCP 取证，恢复后完成复核、签发和重复检索', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'select-harness-'))
  const workspacePath = join(dir, 'workbench.sqlite')
  const options = { path: join(dir, 'pi.sqlite'), replayModel: true }
  let db
  let agent
  let server
  const close = async () => {
    if (server) await new Promise(resolve => server.close(resolve))
    if (agent) await agent.close()
    if (db) db.close()
    server = agent = db = undefined
  }
  t.after(async () => {
    await close()
    await rm(dir, { recursive: true, force: true })
  })
  const boot = async () => {
    db = openWorkspace(workspacePath, { seedHistorical: false })
    agent = await openMedicalHarness(db, options)
    server = createServer(db, agent).listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  const request = (path, data) => fetch(`http://127.0.0.1:${server.address().port}${path}`, data === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  })
  const read = async path => {
    const response = await request(path)
    assert.ok(response.ok)
    return response.json()
  }
  const wait = async id => {
    for (let i = 0; i < 160; i++) {
      const run = await read(`/api/agent/runs/${id}`)
      if (run.status !== 'running') return run
      await delay(50)
    }
    assert.fail('Pi 运行未在测试时限内完成')
  }

  await boot()
  assert.equal((await read('/api/events')).total, 0)
  const check = await (await request('/api/agent/check', {})).json()
  assert.equal(check[0].ready, true)

  const start = await request('/api/agent/runs', { taskCardId: 'NCT03574597' })
  assert.equal(start.status, 202)
  const run = await start.json()
  await close()
  await boot()

  const completed = await wait(run.id)
  assert.equal(completed.status, 'ready', JSON.stringify(completed.calls))
  const successful = completed.calls.filter(call => call.result?.state === 'ok')
  assert.deepEqual(successful.map(call => call.operation), ['search', 'article', 'trial', 'candidate'])
  assert.ok(!JSON.stringify(successful[0].args).includes('38796653'))
  assert.equal(successful[0].result.data.records[0].pmid, '38796653')
  assert.equal(successful[2].result.data.nct, 'NCT03574597')
  assert.ok(successful.every(call => call.durationMs >= 0))
  assert.ok(completed.calls.some(call => call.operation === 'model' && Number.isFinite(call.usage.totalTokens)))

  const pending = await read(`/api/events/${completed.eventId}`)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.before.endpoint, '心血管复合终点（MACE）')
  assert.equal(pending.after.leading, 'HR 0.78')
  assert.match(pending.boundary, /未经多重性调整/)
  assert.ok(pending.after.sources.some(id => pending.sources[id].url.endsWith('#figures')))
  const sign = version => request('/api/briefs', { signer: '演练签发人', items: [{ id: pending.id, version }] })
  assert.equal((await sign(pending.version)).status, 409)
  const review = await request(`/api/events/${pending.id}/review`, {
    expectedVersion: pending.version, status: 'approved', reviewer: '演练复核人', reason: '核对摘要结果及图 1 脚注。'
  })
  assert.equal(review.status, 200)
  const signed = await sign((await review.json()).version)
  assert.equal(signed.status, 201)
  const { id: briefId } = await signed.json()

  const again = await (await request('/api/agent/runs', { taskCardId: 'NCT03574597' })).json()
  const repeated = await wait(again.id)
  assert.equal(repeated.eventId, pending.id)
  assert.equal(repeated.calls.find(call => call.operation === 'candidate').result.reused, true)
  const noHit = await (await request('/api/agent/runs', { taskCardId: 'NCT03574597', from: '2023-01-01', through: '2023-01-31' })).json()
  const noEvidence = await wait(noHit.id)
  assert.equal(noEvidence.status, 'needs_evidence')
  assert.match(noEvidence.note, /零匹配/)

  await close()
  await boot()
  assert.equal((await read('/api/events')).total, 1)
  assert.equal((await read(`/api/events/${pending.id}`)).status, 'published')
  assert.equal((await read('/api/evidence')).items.find(row => row.id === pending.id).briefId, briefId)
  const report = await (await request(`/api/briefs/${briefId}.md`)).text()
  assert.match(report, /离线 MCP 演练/)
  assert.match(report, /38796653\/#figures/)
  assert.match(report, /演练复核人/)

  const flaura = await (await request('/api/agent/runs', {
    taskCardId: 'NCT02296125', from: '2019-11-01', through: '2019-11-30'
  })).json()
  const final = await wait(flaura.id)
  assert.equal(final.status, 'ready', JSON.stringify(final.calls))
  const evidence = await read(`/api/events/${final.eventId}`)
  assert.equal(evidence.taskCardVersion, 1)
  assert.equal(evidence.before.stage, '期中分析')
  assert.equal(evidence.after.stage, '最终分析')
  assert.equal(evidence.after.interval, '95.05% CI 0.64–1.00')
  assert.equal(evidence.after.sources.every(id => evidence.sources[id]), true)
})
