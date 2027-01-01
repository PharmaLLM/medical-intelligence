import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { createServer } from '../app/server.js'
import { openWorkspace } from '../app/store.js'

test('托管前端构建产物，且不暴露构建目录以外的文件', async t => {
  const db = openWorkspace(':memory:')
  const server = createServer(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); db.close() })
  const get = path => fetch(`http://127.0.0.1:${server.address().port}${path}`)

  assert.equal((await get('/assets/missing.js')).status, 404)
  assert.equal((await get('/assets/..%2f..%2fpackage.json')).status, 404)
  assert.equal((await get('/server.js')).status, 404)

  if (!existsSync(new URL('../dist/index.html', import.meta.url))) return
  const page = await get('/')
  assert.equal(page.status, 200)
  const assets = [...(await page.text()).matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1])
  assert.ok(assets.some(path => path.endsWith('.js')) && assets.some(path => path.endsWith('.css')))
  for (const path of assets) assert.equal((await get(path)).status, 200, path)
})
