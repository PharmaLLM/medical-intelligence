import { randomUUID } from 'node:crypto'
import { defineTask } from '@earendil-works/pi-durable'
import { finishRun, getRun, newRun, runByKey, runCalls, trackedCall } from './agent-store.js'
import { cardTask, getStudy, getTaskCard } from './task-cards.js'
import { saveDisclosure } from './disclosures.js'

const day = 86400000
const completed = { status: 'terminal', outcome: { status: 'completed', result: null } }

export function createMonitor(db, sources, startLiterature) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS monitor_schedules (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS registry_observations (
      scope TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
  `)
  const schedules = () => db.prepare('SELECT data FROM monitor_schedules ORDER BY rowid DESC').all().map(row => JSON.parse(row.data))
  const get = id => {
    const row = db.prepare('SELECT data FROM monitor_schedules WHERE id = ?').get(id)
    return row && JSON.parse(row.data)
  }
  const save = row => db.prepare('INSERT OR REPLACE INTO monitor_schedules (id, data) VALUES (?, ?)').run(row.id, JSON.stringify(row))
  const task = defineTask({
    name: 'medical.monitor',
    version: 1,
    initial: () => ({ phase: 'monitor' }),
    phases: {
      async monitor(taskRecord, runtime, context) {
        const schedule = get(taskRecord.input.id)
        if (!schedule?.enabled || schedule.mode !== sources.mode) return runtime.commit(() => completed, context)
        const due = schedule.nextAt
        if (runtime.now() < due) return runtime.sleepUntil(due, { phase: 'monitor' }, context)
        const card = getTaskCard(db, schedule.taskCardId)
        const run = card?.active ? await collect(schedule, card, runtime.now(), context.abortSignal) : undefined
        if (context.abortSignal?.aborted) return
        const current = get(schedule.id)
        const enabled = current.enabled && current.everyMinutes > 0
        const interval = current.everyMinutes * 60000
        const nextAt = enabled ? due + (Math.floor((runtime.now() - due) / interval) + 1) * interval : null
        save({
          ...current, nextAt, enabled,
          ...(run && { lastDueAt: due, lastRunId: run.id, lastRunAt: run.createdAt }),
          lastCompleteThrough: run?.coverage === 'complete' ? run.task.through : current.lastCompleteThrough
        })
        if (enabled) return runtime.sleepUntil(nextAt, { phase: 'monitor' }, context)
        return runtime.commit(() => completed, context)
      }
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({
      status: 'terminal', outcome: { status: 'aborted' }
    }), context)
  })

  return {
    task,
    async attach(harness, context) {
      const root = await harness.root(context)
      const ensure = id => root.commit(async tx => {
        const page = await tx.scanTasks({ kind: task.name, conversationId: root.id }, 100)
        if (!page.items.some(record => record.input.id === id && record.state.status !== 'terminal')) {
          await tx.createTask(task, { id }, { ownership: { kind: 'conversation' }, background: true })
        }
      }, context)
      for (const schedule of schedules().filter(row => row.enabled && row.mode === sources.mode)) await ensure(schedule.id)
      return {
        schedules,
        async create(input) {
          const startDay = input.from || calendarDay(input.nextAt - input.lookbackDays * day, input.timezone)
          const row = { ...input, startDay, id: randomUUID(), enabled: true, mode: sources.mode }
          save(row)
          await ensure(row.id)
          return row
        },
        async setEnabled(id, enabled) {
          const row = get(id)
          if (!row || !row.everyMinutes || row.mode !== sources.mode) return undefined
          if (row.enabled === enabled) return row
          const updated = { ...row, enabled, nextAt: enabled ? Date.now() : row.nextAt }
          save(updated)
          if (enabled) await ensure(id)
          else {
            const inspection = await harness.inspect(context)
            const pending = inspection.tasks.filter(item => item.record.kind === task.name && item.record.input.id === id &&
              item.record.state.status === 'sleeping')
            for (const item of pending) await harness.abortTask(item.record.id, context)
          }
          return updated
        }
      }
    }
  }

  async function collect(schedule, card, now, signal) {
    const through = schedule.through ?? calendarDay(now, card.timezone)
    const overlap = schedule.lastCompleteThrough && calendarDay(Date.parse(schedule.lastCompleteThrough) - 7 * day, 'UTC')
    const from = overlap && overlap > schedule.startDay && !schedule.from ? overlap : schedule.startDay
    const task = {
      ...cardTask(card, getStudy(db, card.study)), from, through, keywords: schedule.keywords ?? card.keywords
    }
    const key = `monitor:${schedule.id}:${schedule.nextAt}`
    if (schedule.kind === 'literature') return startLiterature(task, key, schedule.createdBy)
    const existing = runByKey(db, key)
    if (existing && existing.status !== 'running') return existing
    const run = existing || newRun(db, `source:${randomUUID()}`, {
      key, task, mode: sources.mode, sourceKind: schedule.kind, trigger: 'scheduled', actor: schedule.createdBy
    })
    const operation = schedule.kind === 'registry' ? 'trial' : schedule.kind
    const args = operation === 'trial' ? { nct: run.task.study } : {
      study: run.task.study, query: run.task.keywords, from: run.task.from, through: run.task.through
    }
    const previousCall = runCalls(db, run.id)[0]
    const result = previousCall?.result || (previousCall && sources.mode === 'live'
      ? { state: 'failed', error: '外部取证在结果写入前中断，需核对上次调用。' }
      : await trackedCall(db, run, `source:${run.id}`, operation, args, () => sources.call(operation, args, signal)))
    if (signal?.aborted) return run
    if (result.state !== 'ok') {
      finishRun(db, run.id, 'failed', { coverage: 'failed', note: result.error })
      return getRun(db, run.id)
    }
    const provenance = {
      origin: sources.mode, provider: result.provider, tool: result.tool, runId: run.id,
      firstHitAt: runCalls(db, run.id)[0]?.at, taskCardId: run.task.taskCardId, taskCardVersion: run.task.taskCardVersion
    }
    let found
    if (operation === 'trial') found = recordRegistration(run, result.data, provenance)
    else {
      const inScope = result.data.records.filter(record => record.study === run.task.study && record.date >= run.task.from && record.date <= run.task.through)
      const events = inScope.map(record => saveDisclosure(db, schedule.kind, record, provenance))
      found = {
        events, coverage: result.data.complete ? 'complete' : 'partial',
        note: events.length ? `取得 ${events.length} 项披露，${events.filter(item => item.indexOnly).length} 项仅有索引。`
          : result.data.complete ? '本轮查询完整，范围内无匹配披露。' : '本轮覆盖未完成，已取得的披露可单独核对。'
      }
    }
    const status = found.events.some(item => !item.indexOnly) ? 'ready'
      : found.events.length ? 'needs_evidence' : 'observed'
    finishRun(db, run.id, status, {
      coverage: found.coverage, note: found.note, eventIds: found.events.map(item => item.id)
    })
    return getRun(db, run.id)
  }

  function recordRegistration(run, data, provenance) {
    if (data.nct !== run.task.study) return { events: [], coverage: 'partial', note: '登记号与任务不符。' }
    if (!data.updatedAt) return { events: [], coverage: 'partial', note: '登记已读取。服务未提供更新时间，覆盖待核。' }
    const scope = `${run.mode}:${data.nct}`
    const prior = db.prepare('SELECT data FROM registry_observations WHERE scope = ?').get(scope)
    const before = prior && JSON.parse(prior.data)
    if (data.updatedAt > run.task.through) return { events: [], coverage: 'partial', note: '现行登记晚于观察窗，未用作历史证据。' }
    if (before?.updatedAt > data.updatedAt) return { events: [], coverage: 'partial', note: '服务返回的登记版本早于已有观察。' }
    const fields = {
      status: '状态', design: '设计', population: '人群', arms: '组别',
      primaryOutcomes: '主要终点', enrollment: '入组人数', resultsPosted: '结果发布'
    }
    const changes = before ? Object.keys(fields).filter(field => data[field] && (before[field] ?? '') !== data[field]) : []
    const events = changes.length && data.updatedAt >= run.task.from ? [saveDisclosure(db, 'registry', {
      id: data.nct, study: data.nct, date: data.updatedAt, publisher: 'ClinicalTrials.gov', title: `${data.nct} 登记字段更新`,
      url: `https://clinicaltrials.gov/study/${data.nct}`, location: `登记版本 ${data.version}`,
      text: changes.map(field => `${fields[field]}　${before[field] || '未提供'} → ${data[field] || '未提供'}`).join('\n')
    }, provenance)] : []
    const known = { ...before, ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== '')),
      provider: provenance.provider }
    db.prepare('INSERT OR REPLACE INTO registry_observations (scope, data) VALUES (?, ?)').run(scope, JSON.stringify(known))
    return {
      events, coverage: 'complete',
      note: !before ? '已建立登记观察基线。' : events.length ? '登记字段有变化，已送审。' : '本轮未发现范围内的登记字段变化。'
    }
  }
}

function calendarDay(timestamp, timeZone) {
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone }).format(timestamp)
}
