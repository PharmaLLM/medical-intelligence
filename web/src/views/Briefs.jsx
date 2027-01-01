import { useEffect, useRef, useState } from 'react'
import { actionText, alignmentText, briefTitle, currentText, decisionText, followupText, priorText } from '@shared/narrative.js'
import { post, readDetail, request } from '../lib/api.js'
import { cx, decisions, evidenceIds, formatDate, originLabel, replayRoleText } from '../lib/format.js'
import { useData, useSession, useWorkspace } from '../lib/workspace.jsx'
import { Badge, Button, Card, CoverageBadge, External, Form, Icon, Input, MinutesField, PageHeader, Pager, StatusBadge, Submit, TextArea } from '../ui/index.jsx'
import { CorrectionNotice, FieldChanges, Loaded } from '../ui/shared.jsx'

export default function Briefs({ params }) {
  const { ws, allowed, refresh, notify } = useWorkspace()
  const [page, setPage] = useSession('briefPage', 1)
  const [readyPage, setReadyPage] = useState(1)
  const [mode, setMode] = useState(params.briefId ? 'archive' : null)
  const [conflict, setConflict] = useState(false)
  const wanted = useRef(params.briefId ? Number(params.briefId) : undefined)
  const resource = useData(async () => {
    const [briefs, ready, coverage] = await Promise.all([
      request(`/api/briefs?page=${page}`), request(`/api/events?status=ready&page=${readyPage}`), request('/api/coverage')])
    const [brief, ...items] = await Promise.all([readDetail('briefs', wanted.current || briefs.items[0]?.id),
      ...ready.items.map(item => readDetail('events', item.id))])
    return { briefs, brief, coverage, ready: { ...ready, items: items.filter(item => item && ['approved', 'revised'].includes(item.status)) } }
  }, [page, readyPage])

  async function published(id, message) {
    wanted.current = id
    setConflict(false)
    setMode('archive')
    await refresh()
    if (page !== 1) setPage(1)
    else await resource.reload()
    window.scrollTo(0, 0)
    notify(message)
  }
  function open(id) {
    wanted.current = id
    setMode('archive')
    resource.reload()
  }

  return <>
    <PageHeader title="医学简报" description="预览已通过复核的情报，签发后保留版本和原文依据。" />
    <Loaded resource={resource}>{({ briefs, brief, coverage, ready }) => {
      const view = !brief ? 'draft' : mode || (ready.total ? 'draft' : 'archive')
      return (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="mx-auto w-full max-w-4xl min-w-0">
            {view === 'draft'
              ? <Draft key={ready.items.map(item => `${item.id}:${item.version}`).join()} {...{ ready, coverage, ws, allowed, notify }}
                  conflict={conflict} onConflict={async () => { setConflict(true); await refresh(); await resource.reload() }} onPublished={published} onPage={setReadyPage} />
              : <Published key={brief.id} brief={brief} />}
          </div>
          <aside className="space-y-4 max-lg:order-first lg:sticky lg:top-[76px]">
            <button type="button" aria-pressed={view === 'draft'} onClick={() => setMode('draft')}
              className={cx('card flex w-full items-center gap-3 p-4 text-left transition', view === 'draft' ? 'border-accent/50! bg-accent-tint!' : 'hover:border-line-strong')}>
              <span className="grid size-9 place-items-center rounded-lg bg-accent text-white"><Icon name="edit" /></span>
              <span><strong className="block font-semibold">待签发简报</strong><span className="muted">{ready.total ? `${ready.total} 条可签发` : '可签发覆盖记录'}</span></span>
            </button>
            <Card title="已签发版本" icon="brief" extra={`${briefs.total} 版`} flush className="overflow-hidden">
              <div className="max-h-[60vh] divide-y divide-line overflow-y-auto">
                {briefs.items.map(item => (
                  <button key={item.id} type="button" className="row-item" aria-pressed={view === 'archive' && item.id === brief?.id} onClick={() => open(item.id)}>
                    <strong className="block font-medium">医学情报简报 #{item.id}</strong>
                    <span className="muted">{item.itemCount ? `${item.itemCount} 条` : '覆盖记录'} · {formatDate(item.at)}</span>
                  </button>
                ))}
                {!briefs.items.length && <p className="muted p-4">签发后可查看历史版本。</p>}
              </div>
              <Pager {...briefs} onChange={next => { wanted.current = undefined; setPage(next) }} />
            </Card>
          </aside>
        </div>
      )
    }}</Loaded>
  </>
}

function Paper({ eyebrow, title, stamp, meta, action, children, ...props }) {
  return (
    <article className="animate-fade-up overflow-hidden rounded-md border border-line border-t-4 border-t-shell bg-white shadow-[0_10px_40px_-16px_rgb(15_23_42/0.18)]" {...props}>
      <header className="px-6 pt-8 sm:px-12 sm:pt-10">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-[11.5px] font-semibold tracking-[0.2em] text-ink-3">{eyebrow}</div>
            <h2 className="mt-2 font-reading text-[28px] leading-tight font-bold">{title}</h2>
          </div>
          {stamp}
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-y border-line py-2.5 text-[13px] text-ink-2">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1">{meta}</div>{action}
        </div>
      </header>
      <div className="space-y-8 px-6 py-8 sm:px-12">{children}</div>
    </article>
  )
}

const Section = ({ title, children }) => (
  <section>
    <h3 className="mb-4 flex items-center gap-3 text-[13px] font-semibold tracking-[0.12em] text-shell">{title}<span className="h-px flex-1 bg-line-strong" /></h3>
    {children}
  </section>
)

const DecisionBox = ({ children }) => (
  <section className="rounded-lg border-l-4 border-accent bg-accent-tint/70 px-5 py-4">
    <h3 className="mb-2 flex items-center gap-2 font-semibold text-accent"><Icon name="flag" />需要决定的事项</h3>
    <div className="space-y-2 leading-7">{children}</div>
  </section>
)

function Coverage({ coverage, studies }) {
  const { study } = useWorkspace()
  const cards = (coverage?.cards || []).filter(card => !studies || studies.includes(card.study))
  if (!cards.length) return <p className="muted">覆盖范围为已选条目的披露及引用材料。</p>
  return (
    <Section title="覆盖">
      <div className="divide-y divide-line">
        {cards.map((card, i) => (
          <div key={card.id || i} className="grid gap-2 py-2.5 sm:grid-cols-[110px_1fr]">
            <strong className="font-semibold">{card.name || study(card.study).name}</strong>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {card.sources.map((source, j) => (
                <span key={j} title={source.note} className="inline-flex flex-wrap items-center gap-1.5 text-[13px] text-ink-2">
                  {source.label}<CoverageBadge status={source.status} />
                  {source.gap ? <span className="text-[12px] text-danger">缺 {source.gap}</span> : source.lastCompleteThrough && <span className="muted">至 {source.lastCompleteThrough}</span>}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      {coverage.impact && !studies && <p className="mt-3 text-[13px] text-ink-3">{coverage.impact}</p>}
    </Section>
  )
}

function Unresolved({ items = [], title }) {
  if (!items.length) return null
  return <Section title={title}>
    <ul className="divide-y divide-line">{items.map(item => (
      <li key={item.id} className="flex flex-wrap items-center gap-2 py-2">
        <StatusBadge status={item.status} /> <span>{item.title}（{item.study}）</span>
      </li>
    ))}</ul>
  </Section>
}

function Entry({ item, sources, study, index }) {
  const lines = [
    ['上期依据', priorText(item)], ['本次新增', currentText(item, study)], ['口径', alignmentText(item)],
    ['影响和不确定性', replayRoleText(item, item.boundary), 'text-warn'], ['建议动作', actionText(item)],
    ['未解问题', ['证据核对', '等待读出'].includes(item.taskKind) ? '' : followupText(item)],
    ['医学复核', `${item.review.reviewer} · ${decisions[item.review.status]} · ${replayRoleText(item, item.review.reason)}`]
  ].filter(([, text]) => text)
  const cited = evidenceIds(item).map(id => [id, sources[id]]).filter(([, source]) => source)
  return (
    <div>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 font-reading text-lg font-bold text-slate-400">{String(index + 1).padStart(2, '0')}</span>
        <div className="min-w-0 flex-1">
          <h4 className="text-[17px] leading-snug font-semibold">{briefTitle(item, study)}</h4>
          <p className="muted mt-1">{item.study} · {item.date} · {item.type} · {originLabel(item)}
            {item.correction && <Badge tone="danger" className="ml-2">更正自简报 #{item.correction.briefId}</Badge>}</p>
          <p className="mt-3 text-[15px] leading-7 font-medium">{replayRoleText(item, item.review.conclusion)}</p>
          <dl className="mt-3 divide-y divide-line border-y border-line">
            {lines.map(([label, text, tone]) => (
              <div key={label} className="grid gap-1 py-2.5 sm:grid-cols-[120px_1fr] sm:gap-4">
                <dt className={cx('text-[13px] font-medium', tone || 'text-ink-3')}>{label}</dt><dd className="leading-relaxed text-ink-2">{text}</dd>
              </div>
            ))}
            {item.review.fieldChanges?.length > 0 && <div className="grid gap-1 py-2.5 sm:grid-cols-[120px_1fr] sm:gap-4">
              <dt className="text-[13px] font-medium text-ink-3">字段修订</dt><dd><FieldChanges changes={item.review.fieldChanges} /></dd></div>}
          </dl>
          {cited.length > 0 && <ol className="mt-3 space-y-1 text-[12.5px] text-ink-3">
            {cited.map(([id, source], i) => (
              <li key={id} className="flex gap-1.5"><span className="font-semibold text-accent">[{i + 1}]</span>
                <span><External href={source.url} title={`${source.title} · ${source.location}`}>{source.identifier || source.type}</External>
                  {' · '}{source.location}{source.version && !source.provider && ` · 版本 ${source.version}`}</span></li>
            ))}
          </ol>}
        </div>
      </div>
    </div>
  )
}

function Draft({ ready, coverage, ws, allowed, notify, conflict, onConflict, onPublished, onPage }) {
  const { study } = useWorkspace()
  const studyOf = item => item.studyDetails || study(item.study)
  const canSign = allowed('signer')
  const [excluded, setExcluded] = useState(() => new Set(conflict ? ready.items.map(item => item.id) : []))
  const signer = !ws.actor && <Input label="签发人" name="signer" autoComplete="name" required maxLength={60} placeholder="输入姓名" />
  const chosen = ready.items.filter(item => !excluded.has(item.id))
  const studies = [...new Set(chosen.map(item => item.study))]
  const unresolved = (coverage.unresolved || []).filter(item =>
    studies.includes(item.study) && !chosen.some(chosenItem => chosenItem.id === item.id))

  async function sign(body) {
    try {
      const result = await post('/api/briefs', { items: chosen.map(({ id, version }) => ({ id, version })), signer: body.signer, minutes: body.minutes, decision: body.decision })
      await onPublished(result.id, '简报已签发，证据基线已更新')
    } catch (error) {
      if (error.status === 409) {
        setExcluded(new Set(ready.items.map(item => item.id)))
        notify(error.message, 'danger')
        await onConflict()
      }
      throw error
    }
  }
  const toggle = id => setExcluded(prev => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next })
  const footer = label => (
    <div className="stack rounded-lg bg-subtle p-4">
      {ready.items.length > 0 && <TextArea label="补充决定事项（可选）" name="decision" maxLength={1200} placeholder="请谁在何时前决定什么" />}
      {!ready.items.length && <TextArea label="签发说明（可选）" name="note" maxLength={1200} />}
      <div className="grid-2">{signer}{ready.items.length > 0 && <MinutesField />}</div>
      <div><Submit icon="send" disabled={ready.items.length > 0 && !chosen.length}>{label}</Submit></div>
    </div>
  )

  return (
    <Paper eyebrow="MEDICAL INTELLIGENCE BRIEF" title="待签发简报" stamp={<Badge tone="warn" dot>预览</Badge>}
      meta={<><span className="inline-flex items-center gap-1.5"><Icon name="user" size={14} />
        {!ws.actor ? '签发人待填写' : canSign ? `签发人 ${ws.actor.name}` : '当前账号只能查看预览，签发需由签发人完成。'}</span>
        <span>{ready.total} 条可签发</span></>}>
      {ready.items.length ? (
        <Form onSubmit={sign} className="gap-8!">
          {canSign && <Section title={`选择本页条目（已选 ${chosen.length} / ${ready.items.length}）`}>
            <p className="muted">换页后重新选择。本版只包含所选条目及相关研究的覆盖和未决事项。</p>
            <div className="mt-2 space-y-2">{ready.items.map(item => (
              <label key={item.id} className="flex items-center gap-2">
                <input type="checkbox" checked={!excluded.has(item.id)} onChange={() => toggle(item.id)} />
                <span>纳入 {briefTitle(item, studyOf(item))}（{item.study}）</span>
              </label>
            ))}</div>
          </Section>}
          {chosen.length ? <>
            <Coverage coverage={coverage} studies={studies} />
            <DecisionBox><ul className="list-disc space-y-1 pl-5">{chosen.map(item => <li key={item.id}>{decisionText(item, studyOf(item))}</li>)}</ul></DecisionBox>
            <Unresolved items={unresolved} title="本版范围内的未决事项" />
            <Section title="本期变化">
              <div className="space-y-10">{chosen.map((item, index) => (
                <Entry key={item.id} item={item} sources={item.sources} study={studyOf(item)} index={index} />
              ))}</div>
            </Section>
          </> : <p className="text-ink-2">请选择要纳入预览的条目。</p>}
          {canSign && footer(`签发所选条目（${chosen.length}）`)}
        </Form>
      ) : ready.total ? <p className="text-ink-2">本页没有可签发条目，请切换页码。</p> : (
        <Form className="gap-8!" onSubmit={async body => {
          const result = await post('/api/briefs', { ...body, items: [], coverageOnly: true })
          await onPublished(result.id, '覆盖记录已签发')
        }}>
          <p className="text-ink-2">当前没有待签发情报。可以单独签发一份本期覆盖记录。</p>
          <Coverage coverage={coverage} />
          <Unresolved items={coverage.unresolved} title="未决事项" />
          {canSign && footer('签发覆盖记录')}
        </Form>
      )}
      <Pager {...ready} onChange={onPage} />
    </Paper>
  )
}

function Published({ brief }) {
  const { study } = useWorkspace()
  const ref = useRef(null)
  useEffect(() => { ref.current?.focus({ preventScroll: true }) }, [])
  return (
    <Paper ref={ref} id="published-brief" tabIndex={-1} eyebrow="MEDICAL INTELLIGENCE BRIEF"
      title={`医学情报简报 #${brief.id}${brief.coverageOnly ? '（覆盖记录）' : ''}`}
      stamp={<div aria-hidden="true" className="grid size-16 -rotate-6 place-items-center rounded-full border-2 border-double border-ok/60 text-center leading-tight text-ok ring-4 ring-ok/10">
        <span><span className="block text-[10px] tracking-widest">NO.</span><span className="text-lg font-bold">{brief.id}</span></span></div>}
      meta={<><span className="inline-flex items-center gap-1.5"><Icon name="user" size={14} />{brief.signer} 签发</span>
        <span className="inline-flex items-center gap-1.5"><Icon name="clock" size={14} />{formatDate(brief.at)}</span>
        <span>{brief.items.length ? `${brief.items.length} 条变化` : '覆盖记录'}</span></>}
      action={<Button size="sm" icon="download" href={`/api/briefs/${brief.id}.md`} download>下载 Markdown</Button>}>
      <Coverage coverage={brief.coverage} />
      <DecisionBox>
        {brief.decision && <p className="font-medium">{brief.decision}</p>}
        {brief.items.length ? <ul className="list-disc space-y-1 pl-5">{brief.items.map(item => <li key={item.id}>{decisionText(item, brief.studies[item.study])}</li>)}</ul>
          : <p>{brief.verdict || '本期没有可签发的变化。'}</p>}
        {brief.note && <p className="text-ink-2">签发说明：{brief.note}</p>}
      </DecisionBox>
      <Unresolved items={brief.coverage?.unresolved} title="签发时的未决事项" />
      {brief.items.length > 0 && <Section title="本期变化">
        <div className="space-y-10">{brief.items.map((item, index) => (
          <section key={item.id}>
            <Entry item={item} sources={brief.sources} study={brief.studies[item.study]} index={index} />
            {brief.corrections.filter(target => target.eventId === item.id && target.decision !== 'unaffected')
              .map((target, i) => <CorrectionNotice key={i} target={target} />)}
          </section>
        ))}</div>
      </Section>}
      {brief.followups?.length > 0 && <Section title="延续的未解问题">
        <ul className="space-y-2">{brief.followups.map((task, i) => <li key={i} className="flex flex-wrap items-baseline gap-2">
          <strong className="font-medium">{study(task.study).name}</strong><Badge>{task.kind}</Badge><span className="text-ink-2">{task.question}</span></li>)}</ul>
      </Section>}
    </Paper>
  )
}
