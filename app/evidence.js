export const resultFields = {
  leading: '效应量', interval: '置信区间', pValue: 'P 值', result: '结果数值',
  scope: '人群与结果口径', safety: '安全性'
}

export function eventSourceIds(event) {
  return [...new Set([...event.after.sources, ...event.before.sources])]
}

export function publishedResults(db, { study, origin, through, excluding = '' }) {
  return db.prepare(`
    SELECT e.data FROM events e JOIN briefs b ON b.id = e.brief_id
    WHERE e.status = 'published' AND e.id <> ?
      AND json_extract(e.data, '$.study') = ?
      AND (COALESCE(json_extract(e.data, '$.origin'), 'historical') = 'replay') = ?
      AND json_extract(e.data, '$.date') <= ?
      AND NOT EXISTS (
        SELECT 1 FROM correction_targets c WHERE c.event_id = e.id AND c.decision = 'affected'
      )
    ORDER BY json_extract(e.data, '$.date') DESC, e.brief_id DESC, e.id
  `).all(excluding, study, Number(origin === 'replay'), through).map(row => JSON.parse(row.data))
}

export function citedResultEvidence(event) {
  if (!event?.evidence) return {}
  return Object.fromEntries(event.after.sources.filter(id => Object.hasOwn(event.evidence, id))
    .map(id => [id, event.evidence[id]]))
}

export function comparable(a, b) {
  return identity(a.endpoint) === identity(b.endpoint) && identity(a.analysisSet) === identity(b.analysisSet) &&
    identity(a.timepoint) === identity(b.timepoint) && identity(a.measureVersion) === identity(b.measureVersion)
}

function identity(value) {
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s/g, '')
}
