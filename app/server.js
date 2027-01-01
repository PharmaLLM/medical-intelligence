import http from 'node:http'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assessCorrection, briefMarkdown, feedbackReasons, getBrief, getCorrection, getEvent, listBriefs, listCorrections, listEvents, listEvidence,
  openWorkspace, ownerSnapshot, pilotCsv, pilotMetrics, publishBrief, studyTimeline,
  recordReview, recordSupplement, registerCorrection, reviewLabels, withdrawReview, workspaceSummary
} from './store.js'
import { coverageSnapshot } from './coverage.js'
import { resultFields } from './evidence.js'
import { getRun, latestLiteratureRun, listRuns, runCalls } from './agent-store.js'
import { openMedicalHarness } from './harness.js'
import { checkedMcpServer, McpConfigError, openMcpSettings } from './mcp-settings.js'
import { probeMcpAction, probeMcpServer } from './medical-mcp.js'
import { createHash } from 'node:crypto'
import {
  addFollowup, addPilotRecord, audit, auditTrail, confirmBaseline, deletePilotRecord, effectiveResults, evaluationCsv,
  followupKinds, getMeta, listBaselines, missStages, pilotEvaluation, saveIdentityLink, setMeta, updateFollowup, withdrawBaseline
} from './workspace-records.js'
import { openAccounts, roles } from './accounts.js'
import { isDay, saveDisclosure, sourceRecord } from './disclosures.js'
import { cardTask, getStudy, getTaskCard, listTaskCards, saveTaskCard } from './task-cards.js'

const sharedAssets = ['replay-role-text', 'narrative', 'locate']
const builtTypes = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }

// Serves the Vite build in dist/ plus the modules shared with the backend.
function staticAsset(pathname) {
  if (pathname === '/') return ['../dist/index.html', 'text/html']
  const shared = pathname.match(/^\/([a-z-]+)\.js$/)?.[1]
  if (sharedAssets.includes(shared)) return [`./public/${shared}.js`, 'text/javascript']
  const built = pathname.match(/^\/assets\/([\w-]+\.(js|css|svg))$/)
  if (built) return [`../dist/assets/${built[1]}`, builtTypes[built[2]]]
}

// Rebuilds the frontend when the bundle is missing or older than its sources.
async function ensureFrontend() {
  const root = new URL('../', import.meta.url)
  const mtime = path => stat(new URL(path, root)).then(info => info.mtimeMs, () => 0)
  const files = await readdir(new URL('web/', root), { recursive: true }).catch(() => [])
  const sources = ['vite.config.js', ...files.map(file => `web/${file}`)]
  const newest = Math.max(...await Promise.all([...sources, ...sharedAssets.map(name => `app/public/${name}.js`)].map(mtime)))
  if (await mtime('dist/index.html') > newest) return
  let vite
  try {
    vite = await import('vite')
  } catch {
    if (await mtime('dist/index.html')) return
    throw new Error('前端尚未构建。请先运行 npm ci 安装开发依赖，或在构建环境执行 npm run build。')
  }
  await vite.build({ root: fileURLToPath(new URL('web/', root)), configFile: fileURLToPath(new URL('vite.config.js', root)), logLevel: 'warn' })
}

export function createServer(db, harness, accounts, mcpSettings) {
  const loginAttempts = new Map()
  let loginWindow = 0
  return http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    try {
      const asset = req.method === 'GET' && staticAsset(pathname)
      if (asset) {
        const [file, mime] = asset
        try {
          return send(res, 200, mime, await readFile(new URL(file, import.meta.url)))
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          return pathname === '/' ? send(res, 503, 'text/plain', '前端尚未构建，请运行 npm run build。') : json(res, 404, { error: '找不到该资源。' })
        }
      }
      if (req.method === 'GET' && pathname === '/api/health') {
        const dbReady = db.prepare('SELECT 1 AS ready').get().ready === 1
        return json(res, 200, {
          ok: dbReady, mode: harness?.mode, dbReady, setupRequired: Boolean(accounts?.needsSetup?.()),
          canRun: harness?.canRun, issues: harness?.issues || []
        })
      }
      if (accounts && req.method === 'POST' && pathname === '/api/setup') {
        if (!accounts.needsSetup()) return json(res, 409, { error: '工作台已经完成初始化。' })
        if (!localRequest(req)) return json(res, 403, { error: '请在服务器本机完成初始化，或通过 MI_ADMIN_PASSWORD 设置管理员密码。' })
        const body = await readJson(req)
        const password = passwordInput(body.password)
        if (!(await accounts.setup(password))) return json(res, 409, { error: '工作台已经完成初始化。' })
        audit(db, 'admin', '初始化工作台', 'admin')
        const cookie = await accounts.login('admin', password)
        res.setHeader('Set-Cookie', cookie)
        return json(res, 201, { ok: true })
      }
      if (accounts && req.method === 'POST' && pathname === '/api/login') {
        const body = await readJson(req)
        const username = usernameInput(body.username)
        const password = passwordInput(body.password, 1)
        const now = Date.now()
        if (now >= loginWindow) {
          for (const [key, entry] of loginAttempts) if (now >= entry.resetAt) loginAttempts.delete(key)
          loginWindow = now + 60_000
        }
        const client = process.env.MI_TRUST_PROXY === '1' && req.headers['x-forwarded-for']?.split(',').at(-1).trim()
        const key = `${client || req.socket.remoteAddress}:${username}`
        let entry = loginAttempts.get(key)
        if (!entry || now >= entry.resetAt) {
          entry = { count: 0, resetAt: now + 60_000 }
          loginAttempts.set(key, entry)
        }
        if (entry.count >= 12) return json(res, 429, { error: '登录尝试过多，请稍后重试。' })
        entry.count++
        const cookie = await accounts.login(username, password)
        if (!cookie) return json(res, 401, { error: '账号或密码有误，或账号已停用。' })
        loginAttempts.delete(key)
        res.setHeader('Set-Cookie', cookie)
        return json(res, 200, { ok: true })
      }
      const actor = accounts?.actor(req)
      if (accounts && !actor) return json(res, 401, { error: '请先登录工作台。' })
      if (accounts && req.method === 'POST' && pathname === '/api/logout') {
        await readJson(req)
        res.setHeader('Set-Cookie', accounts.logout(req))
        return json(res, 200, { ok: true })
      }
      if (accounts && pathname === '/api/accounts') {
        authorize(actor, 'admin')
        if (req.method === 'GET') return json(res, 200, accounts.list())
        if (req.method === 'POST') {
          const body = await readJson(req)
          const input = accountInput(body)
          if (!(await accounts.add(input))) return json(res, 409, { error: '账号名称已存在。' })
          audit(db, actor.username, '创建账号', input.username, roles[input.role])
          return json(res, 201, { username: input.username })
        }
      }
      const accountRoute = pathname.match(/^\/api\/accounts\/([a-z0-9._-]+)$/)
      if (accounts && accountRoute && req.method === 'PATCH') {
        authorize(actor, 'admin')
        const body = await readJson(req)
        const password = body.password === undefined || body.password === '' ? undefined : passwordInput(body.password)
        if (body.active !== undefined && typeof body.active !== 'boolean') throw new InputError('账号启停值无效。')
        if (!(await accounts.update(accountRoute[1], { active: body.active, password }))) return json(res, 404, { error: '找不到可修改的团队账号。' })
        audit(db, actor.username, '修改账号', accountRoute[1], [password && '重置密码', body.active === true && '启用', body.active === false && '停用'].filter(Boolean).join('、'))
        return json(res, 200, { ok: true })
      }
      if (req.method === 'GET' && pathname === '/api/workspace/summary') {
        const agent = harness && {
          mode: harness.mode, model: harness.model, canRun: harness.canRun, task: harness.task, connections: harness.connections,
          supportedSources: harness.supportedSources, canConfigureMcp: Boolean(mcpSettings && actor?.role === 'admin'),
          issues: harness.issues || [], gated: harness.gated || []
        }
        const analysts = actor?.role === 'reviewer' ? activeAnalysts(accounts) : undefined
        const team = accounts ? accounts.list().filter(account => account.active).map(({ username, name, role }) => ({ username, name, role })) : []
        const taskCards = listTaskCards(db)
        const mode = harness?.mode || 'live'
        const progress = Object.fromEntries(db.prepare(`SELECT json_extract(data, '$.study') AS study,
          max(status = 'published') AS published FROM events GROUP BY study`).all().map(row => [row.study, row.published ? 'published' : 'found']))
        const baselined = taskCards.filter(card => effectiveResults(db, { study: card.study, origin: mode, through: '9999-12-31' }).length)
          .map(card => card.study)
        return json(res, 200, {
          ...workspaceSummary(db), agent, actor, analysts, feedbackReasons, resultFields,
          taskCards, team, progress, baselined, followupKinds, missStages
        })
      }
      if (req.method === 'GET') {
        if (pathname === '/api/events') {
          const status = searchParams.get('status') || undefined
          if (status && !['pending', 'approved', 'revised', 'needs_evidence', 'published', 'excluded', 'ready'].includes(status)) {
            throw new InputError('事件状态无效。')
          }
          return json(res, 200, listEvents(db, {
            ...pageInput(searchParams), status, domain: searchParams.get('domain'), assignee: searchParams.get('assignee')
          }))
        }
        if (pathname === '/api/briefs') return json(res, 200, listBriefs(db, pageInput(searchParams)))
        if (pathname === '/api/corrections') return json(res, 200, listCorrections(db, pageInput(searchParams)))
        if (pathname === '/api/evidence') return json(res, 200, listEvidence(db, pageInput(searchParams), { mode: harness?.mode }))
        const eventId = pathname.match(/^\/api\/events\/([a-z0-9-]+)$/)?.[1]
        if (eventId) {
          const event = getEvent(db, eventId)
          return sendDetail(res, event && { ...event, timeline: studyTimeline(db, { mode: harness?.mode, study: event.study }) })
        }
        const briefId = pathname.match(/^\/api\/briefs\/(\d+)$/)?.[1]
        if (briefId) return sendDetail(res, getBrief(db, Number(briefId)))
        const correctionId = pathname.match(/^\/api\/corrections\/([a-f0-9-]+)$/)?.[1]
        if (correctionId) return sendDetail(res, getCorrection(db, correctionId))
        if (pathname === '/api/metrics/pilot' || pathname === '/api/metrics/pilot.csv') {
          const { from, through } = dateWindow(searchParams.get('from'), searchParams.get('through'))
          const metrics = pilotMetrics(db, {
            from, through, domain: searchParams.get('domain') || null,
            excludeReplay: searchParams.get('excludeReplay') === '1'
          })
          if (pathname.endsWith('.csv')) {
            res.setHeader('Content-Disposition', `attachment; filename="pilot-${from}-${through}.csv"`)
            return send(res, 200, 'text/csv', pilotCsv(metrics))
          }
          return json(res, 200, metrics)
        }
        if (pathname === '/api/coverage') {
          return json(res, 200, coverageSnapshot(db, { mode: harness?.mode, supportedSources: harness?.supportedSources }))
        }
        if (pathname === '/api/workspace/owner') return json(res, 200, ownerSnapshot(db, harness?.mode))
        if (pathname === '/api/audit') {
          authorize(actor, 'admin', 'signer', 'reviewer')
          return json(res, 200, auditTrail(db))
        }
        if (pathname === '/api/baselines') return json(res, 200, listBaselines(db, harness?.mode))
        if (pathname === '/api/pilot' || pathname === '/api/pilot.csv') {
          const evaluation = pilotEvaluation(db, searchParams.get('domain') || undefined)
          if (pathname === '/api/pilot') return json(res, 200, evaluation)
          res.setHeader('Content-Disposition', 'attachment; filename="pilot-evaluation.csv"')
          return send(res, 200, 'text/csv', evaluationCsv(evaluation))
        }
      }
      if (req.method === 'POST' && pathname === '/api/baselines') {
        authorize(actor, 'reviewer', 'signer')
        const body = await readJson(req)
        if (!getStudy(db, body.study)) throw new InputError('请选择已配置的研究。')
        if (!isDay(body.date)) throw new InputError('请选择基线结果的公开日期。')
        const result = {
          endpoint: requiredText(body.endpoint, '终点', 240), stage: requiredText(body.stage, '分析阶段', 240),
          analysisSet: requiredText(body.analysisSet, '分析集', 240), result: requiredText(body.result, '结果', 1200)
        }
        for (const key of ['timepoint', 'measureVersion', 'leading', 'interval', 'pValue', 'scope', 'safety']) {
          const value = optionalText(body[key], '基线字段')
          if (value) result[key] = value
        }
        result.scope ||= [result.analysisSet, result.timepoint, result.measureVersion].filter(Boolean).join(' · ')
        return json(res, 201, confirmBaseline(db, {
          study: body.study, mode: harness?.mode || 'live', date: body.date, result,
          material: materialInput(body.material, '基线依据'), note: optionalText(body.note, '基线结论'), actor
        }))
      }
      const baselineRoute = pathname.match(/^\/api\/baselines\/(baseline-[a-f0-9-]+)$/)
      if (req.method === 'DELETE' && baselineRoute) {
        authorize(actor, 'reviewer', 'signer')
        return withdrawBaseline(db, baselineRoute[1], actor) ? json(res, 200, { ok: true }) : sendDetail(res)
      }
      if (req.method === 'POST' && pathname === '/api/followups') {
        authorize(actor, 'analyst', 'reviewer', 'signer', 'admin')
        const body = await readJson(req)
        if (!getStudy(db, body.study)) throw new InputError('请选择已配置的研究。')
        if (!followupKinds.includes(body.kind)) throw new InputError('请选择跟进类型。')
        const task = addFollowup(db, {
          study: body.study, mode: harness?.mode, kind: body.kind, question: requiredText(body.question, '跟进问题', 1200),
          owner: optionalText(body.owner, '跟进人') || actor?.name || '', trigger: optionalText(body.trigger, '触发条件'),
          dueDate: optionalDay(body.dueDate) || '', createdBy: actor?.name || ''
        })
        audit(db, actor?.username, '新建跟进', task.id, task.question)
        return json(res, 201, task)
      }
      const followupRoute = pathname.match(/^\/api\/followups\/([a-z0-9-]+)$/)
      if (req.method === 'PATCH' && followupRoute) {
        const body = await readJson(req)
        const close = body.close === true
        if (close) authorize(actor, 'reviewer', 'signer')
        const task = updateFollowup(db, followupRoute[1], {
          close, note: close ? requiredText(body.note, '关闭理由', 1200) : '',
          owner: optionalText(body.owner, '跟进人'), dueDate: optionalDay(body.dueDate)
        }, actor)
        return task ? json(res, 200, task) : json(res, 409, { error: '该跟进事项已关闭或不存在。' })
      }
      if (req.method === 'POST' && pathname === '/api/pilot') {
        const body = await readJson(req)
        return json(res, 201, addPilotRecord(db, body.kind, pilotInput(body), actor))
      }
      const pilotRoute = pathname.match(/^\/api\/pilot\/([a-f0-9-]+)$/)
      if (req.method === 'DELETE' && pilotRoute) {
        authorize(actor, 'admin', 'signer')
        return deletePilotRecord(db, pilotRoute[1], actor) ? json(res, 200, { ok: true }) : sendDetail(res)
      }
      if (pathname === '/api/tasks') {
        if (req.method === 'GET') return json(res, 200, listTaskCards(db))
        if (req.method === 'POST') {
          authorize(actor, 'admin', 'analyst')
          const input = taskCardInput(db, await readJson(req), actor)
          const card = saveTaskCard(db, input)
          audit(db, actor?.username, '新建任务卡', card.id, card.question)
          return json(res, 201, card)
        }
      }
      const cardRoute = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9-]+)$/)
      if (cardRoute && req.method === 'GET') {
        const version = searchParams.has('version') ? expectedVersionInput(Number(searchParams.get('version'))) : undefined
        return sendDetail(res, getTaskCard(db, cardRoute[1], version))
      }
      if (cardRoute && req.method === 'PATCH') {
        authorize(actor, 'admin', 'analyst')
        const current = getTaskCard(db, cardRoute[1])
        if (!current) return sendDetail(res)
        const body = await readJson(req)
        if (body.study !== undefined && body.study !== current.study) throw new InputError('修订任务卡时请保留原研究。')
        const input = taskCardInput(db, { ...current, ...body }, actor)
        const card = saveTaskCard(db, input, current.id, current.version)
        audit(db, actor?.username, '修订任务卡', card.id, `v${card.version} · ${card.question}`)
        return json(res, 200, card)
      }
      const trialRoute = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9-]+)\/trial-search$/)
      if (harness && trialRoute && req.method === 'POST') {
        authorize(actor, 'admin', 'analyst')
        const card = selectedCard(db, trialRoute[1])
        const task = runInput(await readJson(req), { ...harness.task, ...cardTask(card, getStudy(db, card.study)) }, harness.mode)
        return json(res, 200, await harness.trialSearch(task))
      }
      if (harness && pathname === '/api/monitor/schedules') {
        if (req.method === 'GET') return json(res, 200, harness.scheduling.schedules())
        if (req.method === 'POST') {
          authorize(actor, 'analyst', 'admin')
          const input = scheduleInput(db, await readJson(req), harness, actor)
          const schedule = await harness.scheduling.create(input)
          audit(db, actor?.username, '新建排程', schedule.id, `${schedule.study} · ${schedule.kind}`)
          return json(res, 201, schedule)
        }
      }
      const scheduleRoute = pathname.match(/^\/api\/monitor\/schedules\/([a-f0-9-]+)$/)
      if (harness && scheduleRoute && req.method === 'PATCH') {
        authorize(actor, 'analyst', 'admin')
        const { enabled } = await readJson(req)
        if (typeof enabled !== 'boolean') throw new InputError('请选择启用或暂停。')
        const result = await harness.scheduling.setEnabled(scheduleRoute[1], enabled)
        if (result) audit(db, actor?.username, enabled ? '恢复排程' : '暂停排程', result.id, result.study)
        return result ? json(res, 200, result) : json(res, 404, { error: '找不到可变更的排程。' })
      }
      if (req.method === 'POST' && pathname === '/api/sources/import') {
        authorize(actor, 'analyst', 'admin')
        const body = await readJson(req)
        const { kind, records } = disclosureInput(db, body)
        const minutes = minutesInput(body.minutes)
        const humanDiscoveredAt = body.humanDiscoveredAt === undefined ? new Date().toISOString() : timestampInput(body.humanDiscoveredAt)
        const provenance = {
          origin: 'manual', provider: 'manual', tool: 'import', actor: actor?.username,
          humanDiscoveredAt, minutes: minutes === undefined ? undefined : minutes / records.length
        }
        const completeness = ['index', 'excerpt', 'fulltext'].includes(body.completeness) ? body.completeness : undefined
        if (completeness && completeness !== 'index' && records.some(record => !record.text)) throw new InputError('请填写可核对的摘录。')
        const items = records.map(record => {
          const saved = saveDisclosure(db, kind, completeness === 'index' ? { ...record, text: '' } : record, provenance)
          if (completeness && !saved.reused) {
            db.prepare("UPDATE events SET data = json_set(data, '$.completeness', ?) WHERE id = ?").run(completeness, saved.id)
          }
          audit(db, actor?.username, '导入材料', saved.id, record.title)
          return saved
        })
        return json(res, 201, { items })
      }
      if (harness && req.method === 'GET' && pathname === '/api/agent/runs') {
        return json(res, 200, listRuns(db))
      }
      if (harness && req.method === 'GET' && pathname === '/api/agent/runs/latest-literature') {
        const card = selectedCard(db, searchParams.get('taskCardId'))
        const run = latestLiteratureRun(db, card.id, harness.mode)
        return json(res, 200, run ? { ...run, calls: runCalls(db, run.id) } : null)
      }
      if (harness && req.method === 'POST' && pathname === '/api/agent/runs') {
        authorize(actor, 'analyst', 'admin')
        const body = await readJson(req)
        const card = selectedCard(db, body.taskCardId)
        const task = runInput(body, { ...harness.task, ...cardTask(card, getStudy(db, card.study)) }, harness.mode)
        if (!harness.canRun) return json(res, 409, { error: '在线运行需要配置 OPENAI_API_KEY。' })
        return json(res, 202, await harness.start(task, { actor: actor?.username }))
      }
      if (harness && req.method === 'POST' && pathname === '/api/agent/check') {
        authorize(actor, 'analyst', 'admin')
        return json(res, 200, await harness.discover())
      }
      if (mcpSettings && (pathname === '/api/agent/mcp' || pathname === '/api/agent/mcp/check')) {
        if (actor?.role !== 'admin') throw new Forbidden()
        if (pathname === '/api/agent/mcp') {
          if (req.method === 'GET') return json(res, 200, mcpSettings.snapshot())
          if (req.method === 'PUT') {
            const saved = mcpSettings.save(await readJson(req))
            audit(db, actor.username, '保存 MCP 配置', 'mcp', `${saved.enabled ? '启用' : '停用'} · ${saved.servers.length} 个服务`)
            return json(res, 200, saved)
          }
        } else if (req.method === 'POST') {
          const input = checkedMcpServer(await readJson(req), true)
          return json(res, 200, await probeMcpServer(input))
        }
      }
      if (mcpSettings && req.method === 'POST' && pathname === '/api/agent/mcp/probe') {
        if (actor?.role !== 'admin') throw new Forbidden()
        const body = await readJson(req)
        const server = checkedMcpServer(body.server, true)
        const result = await probeMcpAction(server, body.operation, probeArgs(body.operation, body))
        if (result.passed) setMeta(db, `probe:${probeKey(server, body.operation)}`, new Date().toISOString())
        audit(db, actor.username, '试检 MCP 映射', server.id, `${body.operation} · ${result.passed ? '通过' : '未通过'}`)
        return json(res, 200, result)
      }
      const focusRoute = pathname.match(/^\/api\/agent\/runs\/([a-f0-9-]+)\/(focus|identity|dismiss)$/)
      if (harness && req.method === 'POST' && focusRoute) {
        const [, runId, action] = focusRoute
        authorize(actor, ...(action === 'identity' ? ['reviewer'] : ['analyst', 'admin']))
        const run = getRun(db, runId)
        if (!run) return json(res, 404, { error: '找不到该次运行。' })
        const body = await readJson(req)
        const hit = [...(run.unprocessed || []), ...(run.unverified || []), ...(run.broadHits || [])].find(row => row.pmid === body.pmid)
        if (!hit) throw new InputError('该论文不在本次运行的待处理列表中。')
        if (action === 'identity') {
          const url = URL.parse(requiredText(body.url, '依据链接', 2000))
          if (url?.protocol !== 'https:' || url.username || url.password) throw new InputError('请提供有效的 HTTPS 依据链接。')
          saveIdentityLink(db, { mode: run.mode, study: run.task.study, pmid: hit.pmid, url: url.href,
            location: requiredText(body.location, '依据位置', 240), note: requiredText(body.note, '确认理由', 1200) }, actor)
        }
        let next
        if (action === 'dismiss') {
          audit(db, actor?.username, '排除命中', `PMID ${hit.pmid}`, requiredText(body.note, '排除理由', 500))
        } else {
          if (!harness.canRun || run.mode !== harness.mode) return json(res, 409, { error: '当前模式或模型配置无法继续分析。' })
          next = await harness.start({ ...run.task, focusPmid: hit.pmid, focusTitle: hit.title, focusDate: hit.date }, { actor: actor?.username })
        }
        const remaining = list => JSON.stringify((list || []).filter(row => row.pmid !== hit.pmid))
        db.prepare("UPDATE agent_runs SET data = json_set(data, '$.unprocessed', json(?), '$.unverified', json(?), '$.broadHits', json(?)) WHERE id = ?")
          .run(remaining(run.unprocessed), remaining(run.unverified), remaining(run.broadHits), run.id)
        return json(res, 200, { ok: true, runId: next?.id })
      }
      const runRoute = pathname.match(/^\/api\/agent\/runs\/([a-f0-9-]+)$/)
      if (harness && req.method === 'GET' && runRoute) {
        const run = getRun(db, runRoute[1])
        if (!run) return json(res, 404, { error: '找不到该次运行。' })
        return json(res, 200, { ...run, calls: runCalls(db, run.id) })
      }
      const exportRoute = pathname.match(/^\/api\/briefs\/(\d+)\.md$/)
      if (req.method === 'GET' && exportRoute) {
        const brief = getBrief(db, Number(exportRoute[1]))
        if (!brief) return json(res, 404, { error: '找不到该简报。' })
        res.setHeader('Content-Disposition', `attachment; filename="medical-brief-${brief.id}.md"`)
        return send(res, 200, 'text/markdown', briefMarkdown(brief))
      }
      const reviewRoute = pathname.match(/^\/api\/events\/([a-z0-9-]+)\/review$/)
      if (req.method === 'POST' && reviewRoute) {
        authorize(actor, 'reviewer')
        const data = reviewInput(await readJson(req), actor, accounts)
        const result = recordReview(db, reviewRoute[1], data)
        return json(res, result.error ? 409 : 200, result)
      }
      const withdrawRoute = pathname.match(/^\/api\/events\/([a-z0-9-]+)\/withdraw$/)
      if (accounts && req.method === 'POST' && withdrawRoute) {
        const body = await readJson(req)
        const result = withdrawReview(db, withdrawRoute[1], { actor, reason: requiredText(body.reason, '撤回理由', 1500),
          expectedVersion: expectedVersionInput(body.expectedVersion) })
        if (result.forbidden) throw new Forbidden()
        return json(res, result.error ? 409 : 200, result)
      }
      const supplementRoute = pathname.match(/^\/api\/events\/([a-z0-9-]+)\/supplement$/)
      if (accounts && req.method === 'POST' && supplementRoute) {
        authorize(actor, 'analyst')
        const data = supplementInput(await readJson(req), actor)
        const result = recordSupplement(db, supplementRoute[1], data)
        if (result.forbidden) return json(res, 403, { error: '请由补检负责人提交。' })
        if (result.sourceId && data.recheck && harness?.canRun) {
          try {
            const run = await harness.recheck(getEvent(db, supplementRoute[1]), result.sourceId, actor.username)
            result.runId = run.id
          } catch (error) {
            console.error('补检核查启动失败', { eventId: result.id, error: error.message })
            result.recheckError = '补检材料已保存，自动核查未能启动。'
          }
        }
        return json(res, result.error ? 409 : 200, result)
      }
      if (accounts && req.method === 'POST' && pathname === '/api/corrections') {
        authorize(actor, 'analyst')
        const body = await readJson(req)
        const sourceId = requiredText(body.sourceId, '原来源', 500)
        const material = materialInput(body.material, '勘误材料')
        const note = requiredText(body.note, '勘误说明', 1500)
        const result = registerCorrection(db, sourceId, material, note, actor)
        return json(res, result.error ? 409 : 201, result)
      }
      const correctionRoute = pathname.match(/^\/api\/corrections\/([a-f0-9-]+)\/events\/([a-z0-9-]+)$/)
      if (accounts && req.method === 'POST' && correctionRoute) {
        authorize(actor, 'reviewer')
        const { decision, reason } = await readJson(req)
        if (!['affected', 'unaffected'].includes(decision)) throw new InputError('请选择是否影响该条结论。')
        const result = assessCorrection(db, correctionRoute[1], correctionRoute[2], {
          decision, reason: requiredText(reason, '影响判断理由', 1500), actor
        })
        return json(res, result.error ? 409 : 200, result)
      }
      if (req.method === 'POST' && pathname === '/api/briefs') {
        authorize(actor, 'signer')
        const data = signatureInput(await readJson(req), actor)
        const result = publishBrief(db, { ...data, mode: harness?.mode, supportedSources: harness?.supportedSources })
        return json(res, result.error ? 409 : 201, result)
      }
      return json(res, 404, { error: '找不到该页面。' })
    } catch (error) {
      if (error instanceof InputError || error instanceof McpConfigError) return json(res, 400, { error: error.message })
      if (error instanceof Forbidden) return json(res, 403, { error: '此操作需要相应的团队角色。' })
      console.error(error)
      return json(res, 500, { error: '操作未完成，请重试。' })
    }
  })
}

class InputError extends Error {}
class Forbidden extends Error {}

function authorize(actor, ...allowed) {
  if (actor && !allowed.includes(actor.role)) throw new Forbidden()
}

function usernameInput(value) {
  const username = requiredText(value, '用户名', 40).toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(username)) throw new InputError('用户名仅可使用字母、数字、点、下划线或连字符。')
  return username
}

function passwordInput(value, minimum = 12) {
  if (typeof value !== 'string' || value.length < minimum || value.length > 200) {
    throw new InputError(`密码须为 ${minimum}–200 字符。`)
  }
  return value
}

function accountInput(body) {
  if (!Object.hasOwn(roles, body.role) || body.role === 'admin') throw new InputError('请选择团队角色。')
  return {
    username: usernameInput(body.username), name: requiredText(body.name, '姓名', 60),
    role: body.role, password: passwordInput(body.password)
  }
}

function scheduleInput(db, body, harness, actor) {
  const { kind } = body
  const everyMinutes = { daily: 1440, weekly: 10080, once: 0 }[body.cadence] ?? body.everyMinutes
  if (!Object.hasOwn(harness.supportedSources, kind) || !harness.supportedSources[kind]) {
    throw new InputError(harness.gated?.includes(kind) ? '该来源的映射尚未通过试检，请管理员先在 MCP 配置中试检。' : '该来源尚未配置自动连接。')
  }
  const card = selectedCard(db, body.taskCardId)
  const lookbackDays = body.lookbackDays ?? card.lookbackDays
  if (!Number.isInteger(everyMinutes) || everyMinutes < 0 || everyMinutes > 10080) throw new InputError('间隔须为 0 到 10080 分钟。0 表示单次。')
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1 || lookbackDays > 90) throw new InputError('首次回看天数须为 1 到 90。')
  const window = body.from || body.through ? dateWindow(body.from, body.through) : {}
  let nextAt = body.startsAt === undefined || body.startsAt === '' ? Date.now() : Date.parse(body.startsAt)
  if (!Number.isFinite(nextAt)) throw new InputError('首次运行时间无效。')
  let duty
  if (body.at && ['daily', 'weekly'].includes(body.cadence)) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.at)) throw new InputError('执行时间格式应为 HH:MM。')
    const weekday = body.cadence === 'weekly' ? Number(body.weekday ?? 1) : undefined
    if (weekday !== undefined && !(Number.isInteger(weekday) && weekday >= 0 && weekday <= 6)) throw new InputError('请选择星期。')
    duty = { cadence: body.cadence, at: body.at, weekday }
    nextAt = nextDuty(duty, card.timezone)
  }
  return {
    ...(duty && { duty }),
    taskCardId: card.id, study: card.study, timezone: card.timezone, kind, everyMinutes, lookbackDays, ...window,
    keywords: body.keywords === undefined ? undefined : requiredText(body.keywords, '检索词', 300),
    nextAt, createdBy: actor?.username
  }
}

function disclosureInput(db, body) {
  if (!['meeting', 'competitor', 'regulator'].includes(body.kind)) {
    throw new InputError('请选择会议、竞品或监管来源。')
  }
  const records = body.records ?? [body.record]
  if (!Array.isArray(records) || !records.length || records.length > 20) throw new InputError('每次可导入 1 到 20 条来源。')
  let parsed
  try {
    parsed = records.map(sourceRecord)
  } catch (error) {
    throw new InputError(error.message)
  }
  if (parsed.some(record => !getStudy(db, record.study))) throw new InputError('请选择已配置的研究。')
  return { kind: body.kind, records: parsed }
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new InputError('请提交 JSON。')
  }
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 32_768) throw new InputError('提交内容过长。')
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
    return body
  } catch {
    throw new InputError('无法读取提交内容。')
  }
}

function reviewInput(body, actor, accounts) {
  const { status } = body
  if (typeof status !== 'string' || !Object.hasOwn(reviewLabels, status)) {
    throw new InputError('请选择有效的复核决定。')
  }
  const needsReasonCode = ['revised', 'needs_evidence'].includes(status)
  if (needsReasonCode && (actor || body.reasonCode !== undefined) &&
      (typeof body.reasonCode !== 'string' || !Object.hasOwn(feedbackReasons, body.reasonCode))) {
    throw new InputError('请选择主要复核原因。')
  }
  return {
    status, expectedVersion: expectedVersionInput(body.expectedVersion), minutes: minutesInput(body.minutes), reviewer: actor?.name ?? requiredText(body.reviewer, '复核人', 60), reviewerId: actor?.username,
    reason: requiredText(body.reason, '复核理由', 1500),
    reasonCode: needsReasonCode ? body.reasonCode : undefined,
    assignment: actor && status === 'needs_evidence' ? assignmentInput(body, accounts) : undefined,
    conclusion: status === 'revised' ? requiredText(body.conclusion, '修订结论', 1500) : '',
    boundary: status === 'revised' && body.boundary ? requiredText(body.boundary, '解读边界', 1500) : undefined,
    edits: status === 'revised' ? fieldEditsInput(body.edits) : undefined
  }
}

function activeAnalysts(accounts) {
  return accounts.list().filter(account => account.active && account.role === 'analyst')
    .map(({ username, name }) => ({ username, name }))
}

function assignmentInput(body, accounts) {
  const analyst = activeAnalysts(accounts).find(({ username }) => username === body.assignee)
  if (!analyst) throw new InputError('请选择已启用的 BD 账号。')
  if (!isDay(body.dueDate)) throw new InputError('请选择补检期限。')
  return {
    assignee: analyst.username, assigneeName: analyst.name, dueDate: body.dueDate,
    question: requiredText(body.question, '补检问题', 1500)
  }
}

function supplementInput(body, analyst) {
  return {
    analyst, expectedVersion: expectedVersionInput(body.expectedVersion), minutes: minutesInput(body.minutes),
    recheck: body.recheck === true, checked: requiredText(body.checked, '已查来源', 1500),
    reply: requiredText(body.reply, '补检结果', 1500),
    material: body.material === undefined ? undefined : materialInput(body.material, '人工补证')
  }
}

function materialInput(value, type) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('请填写材料出处。')
  const rawUrl = requiredText(value.url, '原始链接', 2000)
  const url = URL.parse(rawUrl)
  if (url?.protocol !== 'https:' || url.username || url.password) throw new InputError('请提供有效的 HTTPS 原始链接。')
  return {
    type, url: url.href, title: requiredText(value.title, '材料标题', 500),
    identifier: requiredText(value.identifier, '材料编号', 160),
    version: requiredText(value.version, '材料版本或日期', 160),
    location: requiredText(value.location, '原文位置', 240), text: requiredText(value.text, '可用摘录', 6000)
  }
}

function fieldEditsInput(value = []) {
  if (!Array.isArray(value) || value.length > 2 * Object.keys(resultFields).length ||
      value.some(edit => !edit || !['before', 'after'].includes(edit.side) ||
        typeof edit.field !== 'string' || !Object.hasOwn(resultFields, edit.field))) {
    throw new InputError('请选择有效的证据字段。')
  }
  if (new Set(value.map(({ side, field }) => `${side}.${field}`)).size !== value.length) {
    throw new InputError('同一字段只可修订一次。')
  }
  return value.map(({ side, field, sourceId, value }) => ({
    side, field, sourceId: requiredText(sourceId, '字段依据', 500), value: requiredText(value, '修订值', 1500),
    label: `${side === 'before' ? '上期' : '本期'}${resultFields[field]}`
  }))
}

export function nextDuty({ at, weekday }, timeZone, now = Date.now()) {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' })
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const start = Math.floor(now / 60000) * 60000 + 60000
  for (let time = start; time <= start + 8 * 86_400_000; time += 60000) {
    const parts = Object.fromEntries(format.formatToParts(time).map(part => [part.type, part.value]))
    if (`${parts.hour}:${parts.minute}` === at && (weekday === undefined || days[weekday] === parts.weekday)) return time
  }
  return now
}

function localRequest(req) {
  const address = req.socket.remoteAddress || ''
  return !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)
}

function probeKey(server, operation) {
  return createHash('sha256').update(JSON.stringify([server.url, operation, server.actions[operation]])).digest('hex')
}

function probeArgs(operation, body) {
  const window = () => dateWindow(body.from, body.through)
  if (operation === 'article') {
    if (!/^\d{1,12}$/.test(body.pmid || '')) throw new InputError('请填写试检用的 PMID。')
    return { pmid: body.pmid }
  }
  if (operation === 'search') return { query: requiredText(body.query, '试检检索词', 300), ...window() }
  if (!/^NCT\d{8}$/.test(body.nct || '')) throw new InputError('请填写试检用的 NCT 登记号。')
  if (operation === 'trial') return { nct: body.nct }
  if (['meeting', 'competitor'].includes(operation)) {
    return { study: body.nct, query: requiredText(body.query, '试检检索词', 300), ...window() }
  }
  throw new InputError('请选择要试检的动作。')
}

function pilotInput(body) {
  const base = { week: requiredText(body.week, '周编号', 40), domain: requiredText(body.domain, '领域', 100) }
  const amount = (key, label) => {
    const value = Number(body[key] || 0)
    if (!Number.isFinite(value) || value < 0 || value > 100000) throw new InputError(`${label}无效。`)
    return value
  }
  if (body.kind === 'week') return { ...base, note: optionalText(body.note, '说明'),
    controlMinutes: amount('controlMinutes', '常规组分钟'), assistedMinutes: amount('assistedMinutes', '辅助组分钟'),
    criticalMisses: amount('criticalMisses', '关键漏报数'), factErrors: amount('factErrors', '重大事实错误数'),
    unsupportedCitations: amount('unsupportedCitations', '无支持引用数') }
  if (body.kind === 'event') return { ...base, title: requiredText(body.title, '事件', 500),
    controlReported: body.controlReported === true, assistedReported: body.assistedReported === true, agentFirst: body.agentFirst === true }
  if (body.kind === 'miss') {
    if (!['discovery', 'extraction'].includes(body.failure)) throw new InputError('请选择发现失败或抽取失败。')
    if (!Object.hasOwn(missStages, body.stage)) throw new InputError('请选择最早发生偏差的环节。')
    return { ...base, title: requiredText(body.title, '漏检材料', 500), failure: body.failure, stage: body.stage,
      critical: body.critical === true, note: optionalText(body.note, '复盘说明') }
  }
  throw new InputError('评估记录类型无效。')
}

function runInput(body, task, mode) {
  const replay = mode === 'replay'
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: task.timezone || 'Asia/Shanghai' })
  const from = body.from ?? (replay ? task.replayFrom || task.from
    : new Date(Date.parse(today) - (task.lookbackDays || 7) * 86_400_000).toISOString().slice(0, 10))
  const through = body.through ?? (replay ? task.replayThrough || task.through : today)
  const window = dateWindow(from, through)
  const keywords = body.keywords === undefined ? task.keywords : requiredText(body.keywords, '检索词', 300)
  return { ...task, ...window, keywords }
}

function dateWindow(from, through) {
  if (!isDay(from) || !isDay(through)) throw new InputError('请选择有效的观察日期。')
  if (from > through) throw new InputError('观察期结束日期须晚于或等于起始日期。')
  return { from, through }
}

function signatureInput(body, actor) {
  const coverageOnly = body.coverageOnly === true && Array.isArray(body.items) && !body.items.length
  if (!coverageOnly && (!Array.isArray(body.items) || !body.items.length)) throw new InputError('请至少选择一条已接受的情报。')
  const ids = new Set()
  const items = body.items.map(item => {
    const id = requiredText(item?.id, '情报编号', 500)
    if (ids.has(id)) throw new InputError('同一条情报只可签发一次。')
    ids.add(id)
    return { id, version: expectedVersionInput(item.version) }
  })
  return {
    signer: actor?.name ?? requiredText(body.signer, '签发人', 60), signerId: actor?.username,
    items, minutes: minutesInput(body.minutes),
    decision: optionalText(body.decision, '待决定事项') || undefined,
    note: coverageOnly ? optionalText(body.note, '签发说明') : undefined
  }
}

function expectedVersionInput(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new InputError('请提供有效的事件或任务卡版本。')
  return value
}

function minutesInput(value) {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1440) {
    throw new InputError('操作耗时须为 0 到 1440 分钟。')
  }
  return value
}

function timestampInput(value) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(timestamp)) throw new InputError('发现时间无效。')
  return new Date(timestamp).toISOString()
}

function pageInput(params) {
  const page = Number(params.get('page') ?? 1)
  const limit = Number(params.get('limit') ?? 20)
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100) throw new InputError('页码或每页条数无效。')
  return { page, limit }
}

function sendDetail(res, data) {
  return data ? json(res, 200, data) : json(res, 404, { error: '找不到该记录。' })
}

function selectedCard(db, id) {
  const card = typeof id === 'string' && getTaskCard(db, id)
  if (!card?.active) throw new InputError('请选择在用任务卡。')
  return card
}

function taskCardInput(db, body, actor) {
  const id = requiredText(body.study, '登记号', 12)
  if (!/^NCT\d{8}$/.test(id)) throw new InputError('请输入有效的 NCT 登记号。')
  const existing = getStudy(db, id)
  const domain = requiredText(body.domain ?? existing?.domain, '领域', 100)
  const question = requiredText(body.question ?? existing?.question, '监测问题', 1200)
  const study = existing ? undefined : {
    id, domain, question, name: requiredText(body.name, '研究名称', 160),
    topic: optionalText(body.topic, '研究主题'), design: optionalText(body.design, '研究设计'),
    population: optionalText(body.population, '研究人群'), arms: optionalText(body.arms, '研究组别'),
    createdAt: new Date().toISOString()
  }
  const lookbackDays = body.lookbackDays ?? 7
  const timezone = body.timezone ?? 'Asia/Shanghai'
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1 || lookbackDays > 90) throw new InputError('回看天数须为 1 到 90。')
  if (typeof timezone !== 'string') throw new InputError('时区无效。')
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone })
  } catch {
    throw new InputError('时区无效。')
  }
  if (body.active !== undefined && typeof body.active !== 'boolean') throw new InputError('任务卡启用值无效。')
  const priorityRules = body.priorityRules ?? {}
  if (!priorityRules || typeof priorityRules !== 'object' || Array.isArray(priorityRules) ||
      Object.values(priorityRules).some(value => !['周审', '优先复核', '当日核实'].includes(value))) {
    throw new InputError('优先级规则须以终点为键，以周审、优先复核或当日核实为值。')
  }
  return {
    study, card: {
      study: id, domain, question, keywords: requiredText(body.keywords, '检索词', 300),
      populationRule: optionalText(body.populationRule, '人群规则'),
      interventionRule: optionalText(body.interventionRule, '干预规则'),
      comparatorRule: optionalText(body.comparatorRule, '对照规则'),
      endpoints: textList(body.endpoints, '终点'), synonyms: textList(body.synonyms, '同义词'),
      priorityRules, lookbackDays, timezone, active: body.active ?? true,
      owner: body.owner === undefined ? actor?.username ?? 'admin' : usernameInput(body.owner), effectiveFrom: new Date().toISOString(),
      replayFrom: optionalDay(body.replayFrom), replayThrough: optionalDay(body.replayThrough),
      knownPositives: textList(body.knownPositives, '已知正例'), knownNegatives: textList(body.knownNegatives, '已知反例'),
      openQuestions: textList(body.openQuestions, '未解问题'),
      populationQuery: optionalText(body.populationQuery, '人群与干预检索式'),
      trackingQuery: optionalText(body.trackingQuery, '研究追踪检索式'),
      questionTerms: textList(body.questionTerms, '未解问题检索词'),
      dateRule: body.dateRule === 'published' ? 'published' : 'indexed'
    }
  }
}

function optionalText(value, name) {
  return value === undefined || value === '' ? '' : requiredText(value, name, 1200)
}

function optionalDay(value) {
  if (value === undefined || value === '') return undefined
  if (!isDay(value)) throw new InputError('日期无效。')
  return value
}

function textList(value = [], name) {
  if (!Array.isArray(value) || value.length > 30) throw new InputError(`${name}须为不超过 30 项的列表。`)
  return value.map(item => requiredText(item, name, 240))
}

function requiredText(value, name, limit) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
    throw new InputError(`请填写${name}（1–${limit} 字符）。`)
  }
  return value.trim()
}

function send(res, status, mime, value) {
  res.writeHead(status, {
    'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  })
  res.end(value)
}

function json(res, status, value) {
  return send(res, status, 'application/json', JSON.stringify(value))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await ensureFrontend()
  const path = process.env.MI_DB || fileURLToPath(new URL('../.data/workspace.sqlite', import.meta.url))
  await mkdir(dirname(path), { recursive: true })
  const db = openWorkspace(path, { seedHistorical: false })
  const accounts = await openAccounts(db, process.env.MI_ADMIN_PASSWORD)
  const issues = []
  let mcpSettings
  try {
    mcpSettings = await openMcpSettings(db, process.env.MI_MCP_CONFIG)
  } catch (error) {
    issues.push(`MCP 配置无法读取，已改用默认来源：${error.message}`)
    mcpSettings = await openMcpSettings(db)
  }
  const gated = []
  const config = { ...mcpSettings.active, servers: mcpSettings.active.servers.map(server => {
    const actions = { ...server.actions }
    for (const kind of ['meeting', 'competitor']) {
      if (needsProbe(server, kind)) {
        delete actions[kind]
        gated.push(kind)
      }
    }
    return { ...server, actions }
  }) }
  function needsProbe(server, kind) {
    return mcpSettings.active.enabled && server.enabled && server.actions[kind] && !getMeta(db, `probe:${probeKey(server, kind)}`)
  }
  const options = {
    path: process.env.MI_PI_DB || `${path}.pi.sqlite`, config,
    modelId: process.env.MI_MODEL, replayModel: process.env.MI_REPLAY_MODEL === '1'
  }
  let harness
  try {
    harness = await openMedicalHarness(db, options)
  } catch (error) {
    if (!options.modelId || !/模型目录/.test(error.message)) throw error
    issues.push(`${error.message}已改用默认模型。`)
    harness = await openMedicalHarness(db, { ...options, modelId: undefined })
  }
  if (!harness.canRun) issues.push('未配置 OPENAI_API_KEY，在线分析暂不可用。可先做连接检查和任务卡试检，或用 MI_REPLAY_MODEL=1 启动演练。')
  for (const server of config.enabled ? config.servers.filter(item => item.enabled) : []) {
    for (const header of Object.values(server.headers || {})) {
      if (header?.env && !process.env[header.env]) issues.push(`${server.label} 缺少凭据环境变量 ${header.env}。`)
    }
  }
  if (gated.length) issues.push('会议或企业动态的自动采集映射尚未通过试检，暂按人工导入处理。')
  Object.assign(harness, { issues, gated })
  const server = createServer(db, harness, accounts, mcpSettings)
  const bind = process.env.MI_BIND || '127.0.0.1'
  server.listen(Number(process.env.MI_PORT || 4173), bind, () => {
    console.log(`医学情报工作台 http://${bind}:${server.address().port}`)
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      await new Promise(resolve => server.close(resolve))
      await harness.close()
      db.close()
    })
  }
}
