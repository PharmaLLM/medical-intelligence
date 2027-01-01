import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { finishRun, listRuns, newRun } from '../app/agent-store.js'
import { coverageComplete } from '../app/coverage.js'
import { createServer } from '../app/server.js'
import { briefMarkdown, getBrief, openWorkspace, publishBrief } from '../app/store.js'

const select = 'NCT03574597'
const flaura = 'NCT02296125'
const window = { from: '2024-05-01', through: '2024-05-31' }

test('完整覆盖仍有待审和待补检时，覆盖记录冻结签发时的未决事项', t => {
  const db = openWorkspace(':memory:')
  t.after(() => db.close())
  db.prepare("UPDATE events SET data = json_set(data, '$.origin', 'live')").run()
  db.prepare("UPDATE events SET status = 'needs_evidence' WHERE id = ?").run('flaura-os-final')
  for (const study of [select, flaura]) {
    const run = newRun(db, study, { task: { study, taskCardId: study, ...window }, mode: 'live' })
    finishRun(db, run.id, 'observed', { coverage: 'complete' })
  }
  const input = { items: [], signer: '覆盖签发', mode: 'live', supportedSources: { literature: true } }
  const { id } = publishBrief(db, input)
  const brief = getBrief(db, id)
  assert.equal(coverageComplete(brief.coverage), true)
  assert.deepEqual(brief.coverage.unresolved.map(item => [item.id, item.status]).sort(), [
    ['flaura-os-final', 'needs_evidence'], ['select-kidney', 'pending']
  ])
  const markdown = briefMarkdown(brief)
  assert.match(markdown, /不能据此判断本期无变化/)
  assert.match(markdown, /签发时的未决事项/)
  assert.match(markdown, /FLAURA.*待补检/)
  assert.match(markdown, /SELECT.*待审/)
  assert.doesNotMatch(markdown, /无需决定/)

  db.prepare("UPDATE events SET status = 'excluded'").run()
  assert.equal(briefMarkdown(getBrief(db, id)), markdown)
  const resolved = publishBrief(db, input)
  assert.match(briefMarkdown(getBrief(db, resolved.id)), /无需决定/)
})

test('最近文献运行按任务卡和模式查询，历史数量及其他类型不影响结果', async t => {
  const db = openWorkspace(':memory:', { seedHistorical: false })
  const server = createServer(db, { mode: 'live' }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    db.close()
  })
  const task = { study: select, ...window }
  const earlier = newRun(db, 'original', { task, mode: 'live' })
  db.prepare("UPDATE agent_runs SET created_at = '2024-06-01T00:00:00Z' WHERE id = ?").run(earlier.id)
  for (let i = 0; i < 31; i++) {
    newRun(db, `registry-${i}`, { task: { ...task, taskCardId: select }, sourceKind: 'registry', mode: 'live' })
  }
  newRun(db, 'other-mode', { task, mode: 'replay' })
  newRun(db, 'supplement', { task, followup: {}, trigger: 'supplement', mode: 'live' })
  newRun(db, 'focused', { task: { ...task, focusPmid: '123' }, trigger: 'focused', mode: 'live' })
  assert.ok(!listRuns(db).some(run => run.id === earlier.id))

  const url = `http://127.0.0.1:${server.address().port}/api/agent/runs/latest-literature`
  const request = async taskCardId => {
    const response = await fetch(`${url}?taskCardId=${taskCardId}`)
    assert.equal(response.status, 200)
    return response.json()
  }
  assert.equal((await request(select)).id, earlier.id)
  assert.equal(await request(flaura), null)
})
