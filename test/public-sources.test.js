import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openAccounts } from '../app/accounts.js'
import { readTrial } from '../app/ctgov.js'
import { medicalSources } from '../app/medical-mcp.js'
import { readPubmedArticle, searchPubmed } from '../app/pubmed.js'
import { createServer } from '../app/server.js'
import { listTaskCards } from '../app/task-cards.js'
import { listEvidence, openWorkspace } from '../app/store.js'

test('预置任务卡包含终点、演练窗口和检索词', () => {
  const db = openWorkspace(':memory:', { seedHistorical: false })
  const cards = Object.fromEntries(listTaskCards(db).map(card => [card.id, card]))
  assert.deepEqual(cards.NCT03574597.endpoints, ['心血管复合终点（MACE）', '肾脏复合终点'])
  assert.equal(cards.NCT02296125.replayFrom, '2019-11-01')
  assert.equal(cards.NCT02296125.replayThrough, '2019-11-30')
  assert.match(cards.NCT02296125.keywords, /osimertinib/)
  assert.equal(cards.NCT02296125.version, 1)
  db.close()
})

test('PubMed 与 ClinicalTrials.gov 适配器输出工作台契约', async () => {
  const fetchImpl = async url => {
    const address = String(url)
    if (address.includes('esearch')) {
      return jsonResponse({ esearchresult: { count: '1', idlist: ['38796653'] } })
    }
    if (address.includes('esummary')) {
      return jsonResponse({
        result: { 38796653: { title: 'Long-term kidney outcomes of semaglutide.', sortpubdate: '2024/05/25', pubmedpubdate: '2024/05/25' } }
      })
    }
    if (address.includes('efetch')) {
      return textResponse(`<PubmedArticle>
        <ArticleTitle>Long-term kidney outcomes of semaglutide</ArticleTitle>
        <PubDate><Year>2024</Year><Month>05</Month><Day>25</Day></PubDate>
        <AbstractText Label="RESULTS">1.8% versus 2.2%. Trial registration: NCT03574597.</AbstractText>
        <PubmedData><History>
          <PubMedPubDate PubStatus="pubmed"><Year>2024</Year><Month>05</Month><Day>26</Day></PubMedPubDate>
        </History></PubmedData>
      </PubmedArticle>`)
    }
    if (address.includes('/studies/NCT03574597')) {
      return jsonResponse({
        hasResults: true,
        protocolSection: {
          identificationModule: { nctId: 'NCT03574597', officialTitle: 'SELECT' },
          statusModule: { overallStatus: 'COMPLETED', lastUpdatePostDateStruct: { date: '2024-05-01' } },
          designModule: { studyType: 'INTERVENTIONAL', enrollmentInfo: { count: 17604 }, designInfo: { allocation: 'RANDOMIZED' } },
          eligibilityModule: { sex: 'ALL', eligibilityCriteria: 'BMI >= 27' },
          armsInterventionsModule: { armGroups: [{ label: 'Semaglutide' }], interventions: [{ name: 'Semaglutide' }] },
          outcomesModule: { primaryOutcomes: [{ measure: 'MACE' }] }
        }
      })
    }
    throw new Error(address)
  }
  const search = await searchPubmed({ query: 'SELECT kidney', from: '2024-05-01', through: '2024-05-31' }, { fetchImpl })
  assert.equal(search.records[0].pmid, '38796653')
  assert.equal(search.complete, true)
  const article = await readPubmedArticle('38796653', { fetchImpl })
  assert.equal(article.pmid, '38796653')
  assert.equal(article.date, '2024-05-25')
  assert.equal(article.indexedAt, '2024-05-26')
  assert.ok(article.sections.some(section => /NCT03574597/.test(section.text)))
  const trial = await readTrial('NCT03574597', { fetchImpl })
  assert.equal(trial.nct, 'NCT03574597')
  assert.equal(trial.updatedAt, '2024-05-01')
})

test('未启用供应商 MCP 且非演练时走公开主通道', async t => {
  const sources = await medicalSources({ enabled: false, servers: [] }, { replay: false })
  t.after(() => sources.close())
  assert.equal(sources.mode, 'live')
  assert.deepEqual(sources.connections.map(item => item.id), ['public-sources'])
  assert.equal(sources.supports('search'), true)
  assert.equal(sources.supports('article'), true)
  assert.equal(sources.supports('trial'), true)
})

test('首次启动可通过设置页创建管理员，证据库展示演练基线', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mi-setup-'))
  const db = openWorkspace(join(dir, 'workbench.sqlite'), { seedHistorical: false })
  const accounts = await openAccounts(db)
  const server = createServer(db, undefined, accounts).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  const health = await (await fetch(`${origin}/api/health`)).json()
  assert.equal(health.setupRequired, true)
  const setup = await fetch(`${origin}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'local-setup-password' })
  })
  assert.equal(setup.status, 201)
  const cookie = setup.headers.get('set-cookie').split(';')[0]
  const evidence = await (await fetch(`${origin}/api/evidence`, { headers: { cookie } })).json()
  assert.equal(evidence.items.length, 0)
  const page = { page: 1, limit: 20 }
  assert.equal(listEvidence(db, page, { mode: 'live' }).items.length, 0)
  const replay = listEvidence(db, page, { mode: 'replay' })
  assert.equal(replay.items.length, 2)
  assert.equal(replay.items[0].endpoint, '心血管复合终点（MACE）')
})

function jsonResponse(value) {
  return { ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) }
}

function textResponse(value) {
  return { ok: true, status: 200, json: async () => JSON.parse(value), text: async () => value }
}
