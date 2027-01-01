import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from '../app/server.js'
import { getBrief, getEvent, listEvidence, openWorkspace } from '../app/store.js'

test('复核两个历史案例，签发选定证据并在重开后保留记录', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'medical-workbench-'))
  const path = join(dir, 'test.sqlite')
  const db = openWorkspace(path)
  const server = createServer(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  const get = async path => {
    const response = await fetch(origin + path)
    assert.equal(response.status, 200)
    return response.json()
  }
  const event = id => get(`/api/events/${id}`)
  const post = (path, body) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const select = 'select-kidney'
  const flaura = 'flaura-os-final'
  const legacyTask = '情报分析师核对图 2。'
  const legacyReason = '分析师已补交图注。'
  db.prepare("UPDATE events SET data = json_set(data, '$.task', ?) WHERE id = ?").run(legacyTask, select)
  const review = async (id, status, extra = {}) => post(`/api/events/${id}/review`, {
    expectedVersion: (await event(id)).version, status, reviewer: '回放复核员', reason: '已核对原文位置及分析口径。', ...extra
  })
  const sign = async (...ids) => {
    const items = await Promise.all(ids.map(async id => ({ id, version: (await event(id)).version })))
    return post('/api/briefs', { signer: '回放签发员', items })
  }

  assert.equal((await get('/api/events')).total, 2)
  assert.equal((await get('/api/evidence')).items.length, 2)
  const previous = await event(select)
  const final = await event(flaura)
  assert.equal(previous.relation, '同一研究的不同终点')
  assert.equal(final.relation, '同一终点的后续分析')
  assert.equal(final.after.sources.length, 2)
  assert.match(final.after.interval, /95\.05%/)
  assert.equal((await sign(select)).status, 409)
  assert.equal((await review(select, 'needs_evidence')).status, 200)
  assert.equal((await sign(select)).status, 409)
  assert.equal((await review(select, 'revised')).status, 400)
  assert.equal((await review(select, 'revised', {
    conclusion: '新增预设肾脏复合终点，P 值未经多重性调整。', reason: legacyReason
  })).status, 200)
  assert.equal((await review(flaura, 'excluded')).status, 200)
  assert.equal((await sign(select, flaura)).status, 409)
  assert.equal((await review(flaura, 'approved')).status, 200)
  assert.equal((await get('/api/evidence')).items.length, 2)
  assert.equal((await sign(select)).status, 201)
  assert.equal((await get('/api/evidence')).items.length, 3)
  assert.equal((await event(flaura)).status, 'approved')
  assert.equal((await sign(flaura)).status, 201)
  assert.equal((await review(flaura, 'approved')).status, 409)

  const saved = openWorkspace(path)
  try {
    assert.equal(listEvidence(saved, { page: 1, limit: 20 }).items.length, 4)
    assert.deepEqual(getEvent(saved, select).history.map(row => row.status), ['revised', 'needs_evidence'])
    const first = getBrief(saved, 1)
    assert.match(first.items[0].review.conclusion, /多重性/)
    assert.equal(first.sources[select].identifier, 'PMID 38796653')
    const historicalReport = await fetch(origin + '/api/briefs/1.md')
    assert.equal(historicalReport.status, 200)
    const markdown = await historicalReport.text()
    assert.match(markdown, /BD 人员核对图 2。/)
    assert.match(markdown, /BD 人员已补交图注。/)
    assert.doesNotMatch(markdown, /分析师/)
    assert.equal(getEvent(saved, select).task, legacyTask)
    assert.equal(first.items[0].task, legacyTask)
    assert.equal(first.items[0].review.reason, legacyReason)
    assert.equal((await fetch(origin + '/replay-role-text.js')).status, 200)
    const report = await fetch(origin + '/api/briefs/2.md')
    assert.equal(report.status, 200)
    assert.match(await report.text(), /95\.05% CI.*\n.*\n[\s\S]*31751012/)
  } finally {
    saved.close()
  }
})
