import { randomUUID } from 'node:crypto'

export function initializeRuns(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      conversation TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'running',
      data TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_calls (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      lookup TEXT NOT NULL,
      args TEXT NOT NULL,
      result TEXT,
      at TEXT NOT NULL,
      duration_ms INTEGER,
      usage TEXT
    );
    CREATE INDEX IF NOT EXISTS agent_calls_run ON agent_calls(run_id);
  `)
}

export function newRun(db, conversation, data) {
  const id = randomUUID()
  db.prepare('INSERT INTO agent_runs (id, conversation, data, created_at) VALUES (?, ?, ?, ?)')
    .run(id, conversation, JSON.stringify(data), new Date().toISOString())
  return getRun(db, id)
}

export function getRun(db, id) {
  return runFromRow(db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id))
}

export function runForConversation(db, id) {
  return runFromRow(db.prepare('SELECT * FROM agent_runs WHERE conversation = ?').get(id))
}

export function listRuns(db, active = false) {
  const sql = active ? "SELECT * FROM agent_runs WHERE status = 'running'"
    : 'SELECT * FROM agent_runs ORDER BY created_at DESC LIMIT 30'
  return db.prepare(sql).all().map(runFromRow)
}

export function latestLiteratureRun(db, taskCardId, mode) {
  return runFromRow(db.prepare(`
    SELECT * FROM agent_runs
    WHERE coalesce(json_extract(data, '$.task.taskCardId'), json_extract(data, '$.task.study')) = ?
      AND json_extract(data, '$.mode') = ?
      AND coalesce(json_extract(data, '$.sourceKind'), 'literature') = 'literature'
      AND json_extract(data, '$.followup') IS NULL
      AND json_extract(data, '$.task.focusPmid') IS NULL
      AND coalesce(json_extract(data, '$.trigger'), '') NOT IN ('focused', 'supplement')
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(taskCardId, mode))
}

export function runByKey(db, key) {
  return runFromRow(db.prepare("SELECT * FROM agent_runs WHERE json_extract(data, '$.key') = ?").get(key))
}

function runFromRow(row) {
  return row && {
    id: row.id, conversation: row.conversation, status: row.status, createdAt: row.created_at, ...JSON.parse(row.data)
  }
}

export function runCalls(db, id) {
  return db.prepare('SELECT * FROM agent_calls WHERE run_id = ? ORDER BY rowid').all(id).map(row => ({
    id: row.id, operation: row.operation, args: JSON.parse(row.args), result: JSON.parse(row.result), at: row.at,
    durationMs: row.duration_ms, usage: JSON.parse(row.usage)
  }))
}

export function finishRun(db, id, status, update) {
  db.prepare('UPDATE agent_runs SET status = ?, data = json_patch(data, ?) WHERE id = ?')
    .run(status, JSON.stringify(update), id)
}

export async function trackedCall(db, run, id, operation, args, work) {
  const lookup = JSON.stringify(args)
  const calls = db.prepare('SELECT id, lookup, operation, result FROM agent_calls WHERE run_id = ? AND operation <> \'model\'').all(run.id)
  const same = calls.find(call => call.id === id)
  if (same?.result) return JSON.parse(same.result)
  const cached = calls.find(call => call.operation === operation && call.lookup === lookup && call.result &&
    JSON.parse(call.result).state === 'ok')
  if (cached) return JSON.parse(cached.result)
  const { tools } = runBudget(run)
  if (!same && calls.length >= tools) return { state: 'failed', error: `本轮已用完 ${tools} 次工具额度。` }
  if (!same) db.prepare('INSERT INTO agent_calls (id, run_id, operation, lookup, args, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, run.id, operation, lookup, lookup, new Date().toISOString())
  const started = performance.now()
  try {
    const result = await work()
    db.prepare('UPDATE agent_calls SET result = ?, usage = ? WHERE id = ?')
      .run(JSON.stringify(result), result.usage ? JSON.stringify(result.usage) : null, id)
    return result
  } finally {
    db.prepare('UPDATE agent_calls SET duration_ms = ? WHERE id = ?').run(Math.round(performance.now() - started), id)
  }
}

export function runBudget(run) {
  return run.followup ? { tools: 6, turns: 3 } : { tools: 12, turns: 6 }
}

export function recordModelResponse(db, run, taskId, message) {
  db.prepare(`
    INSERT OR IGNORE INTO agent_calls (id, run_id, operation, lookup, args, at, duration_ms, usage)
    VALUES (?, ?, 'model', '', ?, ?, ?, ?)
  `).run(`model:${taskId}:${message.timestamp}`, run.id, JSON.stringify({ model: message.model, stopReason: message.stopReason }),
    new Date(message.timestamp).toISOString(), message.durationMs ?? null, JSON.stringify(message.usage))
}
