import { Fragment, useEffect, useRef } from 'react'
import { highlightRanges, locateField, locateFootnote } from '@shared/locate.js'
import { actionText, alignmentText, comparisonKind, decisionText, registryChanges } from '@shared/narrative.js'
import { cx, evidenceIds, originLabel, replayRoleText, scrollBehavior, taskStatus } from '../lib/format.js'
import { useWorkspace } from '../lib/workspace.jsx'
import { Badge, Button, Callout, Card, Disclosure, External, Icon, LinkButton } from '../ui/index.jsx'

const layoutTitles = {
  new: '新增终点', matured: '分析成熟', registry: '登记变更', conflict: '来源冲突', baseline: '建立基线',
  same: '同一分析的新材料', different: '口径不同', correction: '证据更正', disclosure: '来源披露'
}
const completenessLabels = { index: '仅索引', excerpt: '已有摘录', fulltext: '有全文定位' }

function Locate({ sourceId, field, text, ctx, children, className }) {
  const active = ctx.focus.locate?.sourceId === sourceId && ctx.focus.locate?.field === field && ctx.focus.locate?.text === text
  return (
    <button type="button" className={cx('locate', className)} data-tip="点击在右栏原文定位" data-active={active}
      aria-label={`${children || text}，在原文中定位`} onClick={event => ctx.onLocate(sourceId, field, text, event.currentTarget)}>
      {children || text}<Icon name="locate" size={12} className="ml-1 inline align-[-1px] text-blue-500" />
    </button>
  )
}

function ResultCard({ evidence, label, current, conflict, ctx }) {
  const { item } = ctx
  const side = evidence === item.before ? 'before' : evidence === item.after ? 'after' : ''
  const revisedBy = Object.fromEntries((item.history || []).slice().reverse().flatMap(entry => entry.fieldChanges || [])
    .filter(change => change.side === side).map(change => [change.field, change.sourceId]))
  const target = { ...evidence, revisedBy }
  const field = name => {
    const text = evidence[name]
    if (!text) return null
    if (item.disclosureKey || (name !== 'endpoint' && !/\d/.test(text))) return text
    const sourceId = locateField(target, name, item.sources)
    return sourceId ? <Locate sourceId={sourceId} field={name} text={text} ctx={ctx} /> : text
  }
  const stats = ['interval', 'pValue'].filter(name => evidence[name])
  return (
    <section className={cx('flex min-w-0 flex-col gap-2 rounded-xl border p-4',
      conflict ? 'border-rose-300 bg-white shadow-card' : current ? 'border-accent/40 bg-white shadow-raised ring-1 ring-accent/10' : 'border-line bg-subtle')}>
      <div className={cx('flex items-center gap-1.5 text-[12px] font-semibold', conflict ? 'text-danger' : current ? 'text-accent' : 'text-ink-3')}>
        <Icon name={conflict ? 'alert' : current ? 'star' : 'clock'} size={13} />{label}
      </div>
      <div>
        <h4 className="text-[15px] leading-relaxed font-semibold">{evidence.structured ? field('endpoint') : evidence.endpoint}</h4>
        {evidence.stage && <p className="muted">{evidence.stage}</p>}
      </div>
      {evidence.leading && <p className="my-1 text-[22px] leading-snug font-bold tracking-tight">{field('leading')}</p>}
      {stats.length > 0 && <p className="flex flex-wrap gap-x-2 gap-y-1 text-[13px] text-ink-2">{stats.map(name => <span key={name}>{field(name)}</span>)}</p>}
      {evidence.result && <p className="leading-7">{field('result')}</p>}
      {evidence.scope && <p className="text-[13px] whitespace-pre-line text-ink-2">{evidence.scope}</p>}
      {evidence.safety && <p className="text-[13px] leading-7 text-ink-2">{field('safety')}</p>}
      {evidence.sources.length > 0 && <div className="mt-auto pt-1"><LinkButton onClick={() => ctx.onLocate(evidence.sources[0])}>查看依据</LinkButton></div>}
    </section>
  )
}

function Comparison({ ctx }) {
  const { item } = ctx
  const kind = comparisonKind(item)
  const conflict = kind === 'conflict'
  const before = label => <ResultCard evidence={item.before} label={label} conflict={conflict} ctx={ctx} />
  const after = label => <ResultCard evidence={item.after} label={label} current conflict={conflict} ctx={ctx} />
  const pair = 'grid gap-3 @xl:grid-cols-2'
  let body
  if (kind === 'registry') {
    const changes = registryChanges(item)
    body = <>
      <div className="overflow-x-auto rounded-lg border border-line"><table className="table">
        <thead><tr><th>字段</th><th>变更前</th><th>变更后（{item.date}）</th></tr></thead>
        <tbody>{changes.length ? changes.map((row, i) => <tr key={i}><th>{row.field}</th><td className="text-ink-3">{row.before}</td><td className="font-medium text-accent">{row.after}</td></tr>)
          : <tr><td colSpan={3} className="whitespace-pre-line">{item.after.scope}</td></tr>}</tbody>
      </table></div>
      <LinkButton onClick={() => ctx.onLocate(item.after.sources[0])}>查看登记依据</LinkButton>
    </>
  } else if (kind === 'baseline') body = after('首批结果')
  else if (kind === 'disclosure') body = item.before.sources.length ? <div className={pair}>{before('上一版披露')}{after('本次披露')}</div> : after('本次披露')
  else if (kind === 'new' || kind === 'different') body = <div className="grid gap-3">{after('本期新增')}{before('背景参考')}</div>
  else {
    const labels = { conflict: ['已确认版本', '新来源'], matured: [`上期 · ${item.before.stage}`, `本期 · ${item.after.stage}`] }[kind] ||
      [item.background ? '背景参考' : '上期基线', '本期披露']
    body = <div className={pair}>{before(labels[0])}{after(labels[1])}</div>
  }
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[15px] font-semibold">{layoutTitles[kind]}</h3>
        {item.relation !== layoutTitles[kind] && <span className="muted">{item.relation}</span>}
      </div>
      {conflict ? <Callout tone="danger" title="来源冲突">{alignmentText(item)}</Callout> : <p className="text-[13px] text-ink-2">{alignmentText(item)}</p>}
      {body}
    </section>
  )
}

function Boundary({ ctx }) {
  const { item } = ctx
  const text = replayRoleText(item, item.boundary || '')
  const sourceId = locateFootnote(item)
  if (!sourceId) return text
  const parts = text.split(/(?<=[。；])/)
  const index = parts.findIndex(part => /多重性|multiplicity/i.test(part))
  if (index < 0) return <>{text} <Locate sourceId={sourceId} field="footnote" text="查看多重性说明" ctx={ctx} /></>
  return parts.map((part, i) => i === index ? <Locate key={i} sourceId={sourceId} field="footnote" text={part} ctx={ctx} /> : <Fragment key={i}>{part}</Fragment>)
}

export function EventDetail({ item, focus, onLocate, onAsk }) {
  const { ws, study: studyOf, allowed, go, openEvent } = useWorkspace()
  const study = item.studyDetails || studyOf(item.study)
  const ctx = { item, focus, onLocate }
  const kind = comparisonKind(item)
  const published = item.status === 'published'
  const urgent = item.priority === '当日核实' || kind === 'conflict'
  const facts = [item.priorityReason ? `${item.priority}（${item.priorityReason}）` : item.priority,
    item.paths?.length && `命中路径 ${item.paths.join('、')}`, item.materialScope && `材料范围 ${item.materialScope}`,
    completenessLabels[item.completeness]].filter(Boolean)
  const canAsk = allowed('reviewer') && item.status === 'pending' && (!ws.actor || ws.analysts?.length)

  return (
    <div className="@container">
      <header className="border-b border-line px-6 pt-5 pb-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="accent">{study.domain}</Badge><Badge>{item.type}</Badge><Badge>{originLabel(item)}</Badge>
          <External href={`https://clinicaltrials.gov/study/${item.study}`} className="ml-auto font-mono text-[12.5px]">{item.study}</External>
        </div>
        <h2 className="mt-3 text-[22px] leading-snug font-semibold tracking-tight">{item.title}</h2>
        {study.question && <p className="mt-1.5 text-ink-2">{study.question}</p>}
        {facts.length > 0 && <p className="muted mt-2">{facts.join(' · ')}</p>}
      </header>

      <div className="space-y-6 p-6">
        {item.correction && <Callout tone="danger" title="勘误说明"><p>{item.correction.note}</p>
          <LinkButton onClick={() => go('briefs', { briefId: item.correction.briefId })}>查看原简报 #{item.correction.briefId}</LinkButton></Callout>}
        {(item.correctionNotices || []).map(notice => <Callout key={notice.id} tone="danger" title="来源勘误"><p>{notice.note}</p>
          <LinkButton onClick={() => go('quality', { correctionId: notice.id })}>查看勘误</LinkButton></Callout>)}

        <section className={cx('overflow-hidden rounded-xl border', published ? 'border-ok-line bg-ok-tint/60' : urgent ? 'border-warn-line bg-warn-tint' : 'border-accent-line bg-accent-tint/70')}>
          <div className="px-5 py-4">
            <h3 className={cx('flex items-center gap-1.5 text-[12.5px] font-semibold', published ? 'text-ok' : urgent ? 'text-warn' : 'text-accent')}>
              <Icon name={published ? 'checkCircle' : 'flag'} size={14} />{published ? '已签发结论' : '建议结论'}
            </h3>
            <p className="mt-1.5 text-[15.5px] leading-7 font-medium">{replayRoleText(item, item.review?.conclusion || item.summary)}</p>
            {item.boundary && <div className="mt-3 text-[13.5px] leading-6 text-ink">
              <strong className="text-warn">解读边界</strong>{' '}<Boundary ctx={ctx} />
            </div>}
            {item.missingFields?.length > 0 && <div className="mt-3 text-[13.5px]">
              <strong className="text-warn">待补字段</strong>
              <ul className="divide-y divide-line">{item.missingFields.map(gap => (
                <li key={gap} className="flex items-center justify-between gap-3 py-1.5"><span>{gap}</span>
                  {canAsk && <Button size="sm" icon="undo" onClick={() => onAsk(gap)}>退回补检</Button>}</li>
              ))}</ul>
              <p className="muted">已有依据的字段可以先接受，缺项会在签发后进入跟进清单。</p>
            </div>}
          </div>
          <dl className="grid gap-3 border-t border-black/5 bg-white/60 px-5 py-3.5 text-[13.5px] @xl:grid-cols-2">
            <div><dt className="text-[12px] font-semibold text-ink-3">需要决定的事项</dt><dd className="mt-0.5 text-ink">{decisionText(item, study)}</dd></div>
            <div><dt className="text-[12px] font-semibold text-ink-3">建议动作</dt><dd className="mt-0.5 text-ink-2">{actionText(item)}</dd></div>
          </dl>
        </section>

        <Comparison ctx={ctx} />

        {item.recheck && <section className="space-y-3">
          <h3 className="text-[15px] font-semibold">补检核查建议</h3>
          <ResultCard evidence={item.recheck.after} label="补检材料" ctx={ctx} />
          <p className="text-ink-2">{item.recheck.boundary}</p><p className="text-ink-2">{replayRoleText(item, item.recheck.task)}</p>
        </section>}

        <section>
          <div className="mb-1.5 flex items-center gap-2"><h3 className="text-[15px] font-semibold">后续追踪</h3>{taskStatus(item) && <Badge>{taskStatus(item)}</Badge>}</div>
          <p className="text-ink-2">{replayRoleText(item, item.task)}</p>
        </section>

        <div className="space-y-2">
          {item.related?.length > 0 && <Disclosure icon="layers" title={`另有 ${item.related.length} 条同研究的近期披露`}>
            {item.related.map(row => <p key={row.id}><span className="muted mr-2">{row.date} · {row.type}</span><LinkButton arrow={false} onClick={() => openEvent(row.id)}>{row.title}</LinkButton></p>)}
          </Disclosure>}
          {item.timeline?.length > 1 && <Disclosure icon="timeline" title="研究时间线" count={item.timeline.length}>
            <ol className="timeline">{item.timeline.map((row, i) => (
              <li key={row.id || i} style={row.id === item.id ? { '--dot': '#2563EB' } : undefined}>
                <div className="muted">{row.date} · {row.type}</div>
                {row.id === item.id ? <strong>{row.title}（当前）</strong> : row.id
                  ? <LinkButton arrow={false} onClick={() => openEvent(row.id)}>{row.title}</LinkButton>
                  : <External href={row.url}>{row.title}</External>}
              </li>
            ))}</ol>
          </Disclosure>}
          <Disclosure icon="flask" title="研究设计与入组">
            {[study.design, study.population, study.arms].filter(Boolean).map((text, i) => <p key={i} className="text-ink-2">{text}</p>)}
          </Disclosure>
        </div>
      </div>
    </div>
  )
}

function shortLabels(sources) {
  const labels = sources.map(shortLabel)
  return labels.map((label, i) => {
    const tail = String(sources[i].location || '').split(/\s*·\s*/)[1]
    if (!tail || labels.indexOf(label) === labels.lastIndexOf(label)) return label
    return tail.length > 12 ? `${tail.slice(0, 11)}…` : tail
  })
}

function shortLabel(source) {
  if (source.type === '试验登记') return '登记记录'
  const [head, tail = ''] = String(source.location || source.type || '出处').split(/\s*[·:：]\s*/)
  const label = /^(图|表|fig|table)/i.test(head) && /脚注|footnote/i.test(tail) ? `${head} 脚注`
    : /^(图|表|fig|table)/i.test(head) && /图注|caption/i.test(tail) ? `${head} 图注`
    : head === '摘要' && /论文|文献/.test(source.type || '') ? '论文摘要' : head
  return label.length > 10 ? `${label.slice(0, 9)}…` : label
}

function Highlighted({ text, ranges }) {
  if (!ranges?.sentence) return text
  const { sentence, marks } = ranges
  const inner = []
  let at = sentence[0]
  for (const [from, to] of marks) {
    inner.push(text.slice(at, from), <mark key={from}>{text.slice(from, to)}</mark>)
    at = to
  }
  inner.push(text.slice(at, sentence[1]))
  return <>{text.slice(0, sentence[0])}<span className="hit-sentence">{inner}</span>{text.slice(sentence[1])}</>
}

async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  const area = Object.assign(document.createElement('textarea'), { value: text })
  document.body.append(area); area.select(); document.execCommand('copy'); area.remove()
}

export function SourcePanel({ item, focus, onLocate, sheet, onCloseSheet }) {
  const { ws, go, notify, fail } = useWorkspace()
  const panel = useRef(null)
  const ids = evidenceIds(item).filter(id => item.sources[id])
  const sourceId = ids.includes(focus.sourceId) ? focus.sourceId : ids[0]
  const source = item.sources[sourceId]

  useEffect(() => {
    if (!focus.tick || !panel.current) return
    panel.current.querySelector('h3')?.focus({ preventScroll: true })
    const hit = panel.current.querySelector('.hit-sentence')
    const reader = panel.current.querySelector('.reading-box')
    if (reader) reader.scrollTop = hit ? Math.max(0, hit.offsetTop - 60) : 0
    // Scroll only the side column so the comparison stays in place.
    const column = panel.current.parentElement
    if (column.scrollTop > 0) column.scrollTo({ top: 0, behavior: scrollBehavior() })
  }, [focus.tick])

  useEffect(() => {
    if (!sheet) return
    const onKey = event => { if (event.key === 'Escape') onCloseSheet() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [sheet, onCloseSheet])

  if (!source) return <Card title="原文依据" icon="literature"><p className="muted">暂无原文依据。</p></Card>
  const labels = shortLabels(ids.map(id => item.sources[id]))
  const text = source.text || ''
  const located = focus.locate?.sourceId === sourceId ? focus.locate : null
  const ranges = located && highlightRanges(text, located)
  const citation = [source.title, source.identifier, source.date, source.location, source.url].filter(Boolean).join('. ')

  return <>
    {sheet && <div className="fixed inset-0 z-40 animate-fade bg-slate-900/30 desk:hidden" onClick={onCloseSheet} />}
    <section ref={panel} id="source-panel" aria-label="原文依据" className={cx('card',
      sheet && 'max-desk:fixed max-desk:inset-x-0 max-desk:bottom-0 max-desk:z-50 max-desk:max-h-[80vh] max-desk:animate-slide-up max-desk:overflow-y-auto max-desk:rounded-b-none max-desk:shadow-float')}>
      <div className="card-head">
        <h2 className="card-title"><Icon name="literature" className="text-ink-3" />原文依据<span className="muted font-normal">{ids.length} 处</span></h2>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" icon="copy" title="复制出处引用" onClick={() => copyText(citation).then(() => notify('已复制出处引用'), fail)}>复制引用</Button>
          {sheet && <Button size="sm" variant="ghost" icon="close" aria-label="关闭" className="desk:hidden" onClick={onCloseSheet} />}
        </div>
      </div>
      <div className="space-y-3 p-4">
        <div role="group" aria-label="选择原文依据" className="flex flex-wrap gap-1.5">
          {ids.map((id, index) => (
            <button key={id} type="button" aria-pressed={id === sourceId} title={item.sources[id].location}
              aria-label={`${index + 1} ${labels[index]} ${item.sources[id].title}`} onClick={() => onLocate(id)}
              className={cx('flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] font-medium transition',
                id === sourceId ? 'border-accent bg-accent text-white' : 'border-line bg-subtle text-ink-2 hover:border-accent-line')}>
              <span className="opacity-70">{index + 1}</span>{labels[index]}
            </button>
          ))}
        </div>
        {located && <p role="status" className={cx('flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px]', ranges.sentence ? 'bg-amber-50 text-amber-900' : 'bg-sunken text-ink-2')}>
          <Icon name="locate" size={14} className="mt-0.5" />
          <span>{ranges.sentence ? '已定位' : '已打开所引片段，未找到逐字匹配'}：{located.text}</span>
        </p>}
        <div id="source-detail" key={sourceId} className="animate-fade space-y-2">
          <p className="muted">{[source.type, source.date].filter(Boolean).join(' · ')}</p>
          <h3 tabIndex={-1} lang="en" className="text-[14.5px] leading-snug font-semibold">{source.title}</h3>
          {(source.identifier || source.version) && <p className="muted">{[source.identifier, source.version && `版本 ${source.version}`].filter(Boolean).join(' · ')}</p>}
          <div className="reading-box relative rounded-lg border border-line bg-subtle/70 px-4 py-3 desk:max-h-[300px] desk:overflow-y-auto">
            <div className="mb-1.5 text-[12px] font-semibold text-ink-3">{source.location}</div>
            <p className="reading"><Highlighted text={text} ranges={ranges} /></p>
          </div>
          {source.provider && <p className="muted">取得通道 {source.provider} · {source.tool}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[13px]">
            <External href={source.url} className="font-medium">打开原始来源</External>
            {ws.actor?.role === 'analyst' && item.status !== 'excluded' &&
              <LinkButton arrow={false} className="text-danger!" onClick={() => go('quality', { correctionSourceId: sourceId, correctionSource: source })}>登记此来源勘误</LinkButton>}
          </div>
        </div>
      </div>
    </section>
  </>
}
