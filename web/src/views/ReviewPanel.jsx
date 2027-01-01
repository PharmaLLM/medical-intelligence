import { useImperativeHandle, useRef } from 'react'
import { post } from '../lib/api.js'
import { cx, decisions, formatDate, materialFields, quickReason, replayRoleText, scrollBehavior } from '../lib/format.js'
import { useDraft, useWorkspace } from '../lib/workspace.jsx'
import { Badge, Card, Check, Disclosure, Form, Icon, Input, LinkButton, MaterialFields, MinutesField, Select, StatusBadge, Submit, TextArea } from '../ui/index.jsx'
import { Deadline, FieldChanges } from '../ui/shared.jsx'

const choiceStyles = {
  approved: { icon: 'check', on: 'border-teal-600 bg-ok-tint text-ok ring-1 ring-teal-600', tint: 'text-ok' },
  revised: { icon: 'edit', on: 'border-accent bg-accent-tint text-accent ring-1 ring-accent', tint: 'text-accent' },
  needs_evidence: { icon: 'undo', on: 'border-amber-500 bg-warn-tint text-warn ring-1 ring-amber-500', tint: 'text-warn' },
  excluded: { icon: 'close', on: 'border-rose-400 bg-rose-50/70 text-rose-800 ring-1 ring-rose-400', tint: 'text-rose-700/70' }
}
const placeholders = {
  approved: '可使用快捷理由，或写下核对结果', revised: '必填：说明修改了什么、为什么修改',
  needs_evidence: '必填：说明缺少哪项依据', excluded: '必填：说明排除原因'
}
const quickReasons = [quickReason, '数字与原文一致，分析口径相符。', '结论与解读边界表述恰当。']

export function needsMySupplement(item, actor) {
  const task = item.supplement
  return Boolean(task && !task.closedAt && item.status === 'needs_evidence' && task.assignee === actor?.username)
}

function useConflict(onChanged) {
  const { notify } = useWorkspace()
  return async work => {
    try { return await work() } catch (error) {
      if (error.status === 409) { await onChanged().catch(() => {}); notify(error.message, 'danger') }
      throw error
    }
  }
}

function reviewChoices(item, ws) {
  const blocked = item.indexOnly || (item.status === 'needs_evidence' && item.supplement && !item.supplement.closedAt)
  return ['approved', 'revised', 'needs_evidence', 'excluded'].filter(choice => {
    if (choice === 'approved' && (item.correction || blocked)) return false
    if (choice === 'revised' && blocked) return false
    if (choice === 'needs_evidence' && ws.actor && (item.indexOnly || !ws.analysts?.length)) return false
    return true
  })
}

export function ReviewPanel({ ref, item, onReviewed, onChanged, onLocate }) {
  const { ws, allowed, go, notify } = useWorkspace()
  const guard = useConflict(onChanged)
  return (
    <Card title="医学复核" icon="shield" extra={<StatusBadge status={item.status} />}>
      {item.status === 'published' ? <div className="space-y-1">
        <p className="text-ink-2">此条目已纳入简报。</p>
        <LinkButton onClick={() => go('briefs', { briefId: item.briefId })}>查看签发版本 #{item.briefId}</LinkButton>
      </div> : !allowed('reviewer') ? <WaitingNote item={item} />
        : <ReviewForm ref={ref} item={item} onReviewed={onReviewed} guard={guard} />}

      {ws.actor?.role === 'reviewer' && ['approved', 'revised'].includes(item.status) && (
        <Disclosure plain title="撤回待签发">
          <Form submit="确认撤回" onSubmit={body => guard(async () => {
            await post(`/api/events/${item.id}/withdraw`, { ...body, expectedVersion: item.version })
            await onChanged(); notify('已撤回待签发事件')
          })}>
            <TextArea label="撤回理由" name="reason" required maxLength={1500} />
          </Form>
        </Disclosure>
      )}

      {item.history.length > 0 && <Disclosure title="复核记录" count={item.history.length} defaultOpen>
        <ol className="timeline">{item.history.map((entry, i) => (
          <li key={i} className="space-y-1 text-[13px]">
            <div className="font-medium">{entry.reviewer} · {decisions[entry.status]}</div>
            <time dateTime={entry.at} className="muted block">{formatDate(entry.at)}</time>
            <p className="text-ink-2">{replayRoleText(item, entry.reason)}</p>
            {entry.reasonCode && <p className="text-ink-2"><span className="text-ink-3">主要原因　</span>{ws.feedbackReasons[entry.reasonCode]}</p>}
            {entry.assignment && <p className="text-ink-2"><span className="text-ink-3">补检　</span>{entry.assignment.question} · {replayRoleText(item, entry.assignment.assigneeName)} · {entry.assignment.dueDate}</p>}
            <FieldChanges changes={entry.fieldChanges} onLocate={id => onLocate(id)} />
            {entry.status === 'revised' && <p className="text-ink-2"><span className="text-ink-3">修订结论　</span>{entry.conclusion}</p>}
          </li>
        ))}</ol>
      </Disclosure>}
    </Card>
  )
}

// Scrolls the side column on desktop so the rest of the page stays put.
function reveal(node) {
  const column = node?.closest('aside')
  if (!column) return
  if (getComputedStyle(column).overflowY === 'auto') {
    const offset = node.closest('section').getBoundingClientRect().top - column.getBoundingClientRect().top
    if (offset > column.clientHeight / 2 || offset < 0) column.scrollTo({ top: column.scrollTop + offset, behavior: scrollBehavior() })
  } else node.scrollIntoView({ block: 'start', behavior: scrollBehavior() })
}

function ReviewForm({ ref, item, onReviewed, guard }) {
  const { ws, notify } = useWorkspace()
  const choices = reviewChoices(item, ws)
  const box = useRef(null)
  const { values, update, bind, clear } = useDraft(`${item.id}:review-form`, {
    status: '', reviewer: item.review?.reviewer ?? '', conclusion: item.review?.conclusion || item.summary || '',
    boundary: item.boundary || '', question: item.supplement?.question ?? '', assignee: item.supplement?.assignee ?? '',
    dueDate: item.supplement?.dueDate ?? '', 'before.source': item.correction?.sourceId ?? '', 'after.source': item.correction?.sourceId ?? ''
  })
  const status = choices.includes(values.status) ? values.status : ''
  const choose = next => update(prev => ({ status: next, ...(next !== 'approved' && quickReasons.includes(prev.reason) ? { reason: '' } : {}) }))

  useImperativeHandle(ref, () => ({
    chooseIndex(index) {
      if (!choices[index]) return
      choose(choices[index])
      reveal(box.current)
    },
    ask(gap) {
      if (!choices.includes('needs_evidence')) return
      update({ status: 'needs_evidence', reasonCode: 'missing_source', question: `请补充：${gap}`, reason: `缺少依据：${gap}。` })
      reveal(box.current)
    }
  }))

  const submit = (body, fields) => guard(async () => {
    if (!status) throw new Error('请先选择一个复核决定。')
    const edits = ['before', 'after'].flatMap(side => Object.keys(ws.resultFields)
      .filter(field => fields.get(`${side}.${field}`)?.trim())
      .map(field => ({ side, field, value: fields.get(`${side}.${field}`), sourceId: fields.get(`${side}.source`) })))
    await post(`/api/events/${item.id}/review`, { ...body, status, expectedVersion: item.version, edits })
    clear()
    const following = await onReviewed(item.id)
    notify(following ? '已保存复核决定，已打开本页下一条待审' : '已保存复核决定')
  })

  return (
    <div ref={box} className="scroll-mt-4">
      <Form id="review-form" onSubmit={submit}>
        {ws.actor ? <p className="muted">复核人 {ws.actor.name}</p>
          : <Input label="复核人" autoComplete="name" maxLength={60} required placeholder="输入姓名" {...bind('reviewer')} />}
        {item.indexOnly && <p className="text-ink-2">请在「监测与来源」按相同发布方和编号补交可读材料。</p>}
        {ws.actor && !ws.analysts?.length && !item.indexOnly && <p className="muted">创建并启用 BD 账号后可分派补检。</p>}
        <div role="group" aria-label="复核决定" className="grid grid-cols-2 gap-2">
          {choices.map((choice, index) => {
            const style = choiceStyles[choice]
            return (
              <button key={choice} type="button" aria-pressed={status === choice} aria-keyshortcuts={String(index + 1)} onClick={() => choose(choice)}
                className={cx('flex h-10 items-center gap-2 rounded-lg border px-2.5 text-[13.5px] font-medium transition duration-150',
                  status === choice ? style.on : 'border-line-strong bg-white text-ink hover:bg-subtle')}>
                <Icon name={style.icon} className={status === choice ? '' : style.tint} strokeWidth={2.2} />
                <span className="flex-1 text-left whitespace-nowrap">{decisions[choice]}</span>
                <kbd className="opacity-60 max-desk:hidden">{index + 1}</kbd>
              </button>
            )
          })}
        </div>

        {status === 'revised' && <fieldset className="stack animate-fade-up">
          <TextArea label="修订结论" maxLength={1500} rows={3} required {...bind('conclusion')} />
          <TextArea label="解读边界" maxLength={1500} {...bind('boundary')} />
          {[['before', '上期'], ['after', '本期']].map(([side, label]) => item[side].sources.length > 0 && (
            <Disclosure key={side} title={`修订${label}证据字段`}>
              {Object.entries(ws.resultFields).map(([field, name]) =>
                <Input key={field} label={name} maxLength={1500} placeholder={item[side][field] || '未记录'} {...bind(`${side}.${field}`)} />)}
              <Select label="该侧修订依据" {...bind(`${side}.source`)} options={{ '': '修改字段时选择依据',
                ...Object.fromEntries(item[side].sources.filter(id => item.sources[id]).map(id => [id, `${item.sources[id].title} · ${item.sources[id].location}`])) }} />
            </Disclosure>
          ))}
        </fieldset>}
        {['revised', 'needs_evidence'].includes(status) && <Select className="animate-fade-up" label="主要复核原因" required
          options={{ '': '选择一个原因', ...ws.feedbackReasons }} {...bind('reasonCode')} />}
        {status === 'needs_evidence' && ws.actor && <fieldset className="stack animate-fade-up">
          <TextArea label="补检问题" maxLength={1500} required {...bind('question')} />
          <Select label="补检负责人" required {...bind('assignee')}
            options={{ '': '选择 BD 人员', ...Object.fromEntries(ws.analysts.map(({ username, name }) => [username, `${name} · ${username}`])) }} />
          <Input label="补检期限" type="date" required {...bind('dueDate')} />
        </fieldset>}

        <div className="space-y-2">
          <TextArea label="复核理由" maxLength={1500} rows={3} required placeholder={placeholders[status] || '记录核对结果、修改原因或需补检的资料'} {...bind('reason')} />
          {choices.includes('approved') && ['', 'approved'].includes(status) && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="快捷理由">
              {quickReasons.map(reason => (
                <button key={reason} type="button" className={cx('chip', values.reason === reason && 'border-ok-line! bg-ok-tint! text-ok!')}
                  onClick={() => { update({ status: 'approved', reason }); box.current?.querySelector('button[type="submit"]')?.focus({ preventScroll: true }) }}>
                  <Icon name="plus" size={12} />{reason.replace(/。$/, '')}
                </button>
              ))}
            </div>
          )}
        </div>
        <MinutesField {...bind('minutes')} />
        <Submit className="w-full">保存复核</Submit>
      </Form>
    </div>
  )
}

function WaitingNote({ item }) {
  const { ws, allowed, hasRole, go } = useWorkspace()
  if (['approved', 'revised'].includes(item.status)) return <div className="space-y-1">
    <p className="text-ink-2">复核已通过，等待签发人签发。</p>{allowed('signer') && <LinkButton onClick={() => go('briefs')}>去签发</LinkButton>}
  </div>
  if (item.status === 'excluded') return <p className="text-ink-2">此条目已被排除。</p>
  if (item.status === 'needs_evidence') return <p className="text-ink-2">等待 BD 人员补交材料，补齐后回到医学复核人。</p>
  if (hasRole('reviewer')) {
    const names = ws.team.filter(account => account.role === 'reviewer').map(account => account.name).join('、')
    return <p className="text-ink-2">下一步由医学复核人（{names}）登录后提交决定。当前账号只能查看。</p>
  }
  return <div className="space-y-1">
    <p className="text-ink-2">还没有医学复核人账号，流程会停在这里。</p>
    {allowed('admin') ? <LinkButton onClick={() => go('accounts')}>去创建账号</LinkButton> : <p className="muted">请联系管理员创建。</p>}
  </div>
}

export function SupplementPanel({ item, onChanged, onLocate }) {
  const { ws } = useWorkspace()
  const task = item.supplement
  const mine = needsMySupplement(item, ws.actor)
  return (
    <Card title="补检任务" icon="search" className={mine ? 'border-warn-line' : ''}
      extra={<Badge tone={task.closedAt ? 'neutral' : item.status === 'pending' ? 'accent' : 'warn'} dot>{task.closedAt ? '已办结' : item.status === 'pending' ? '待复核' : '待补检'}</Badge>}>
      <div>
        <p>{task.question}</p>
        <p className="muted mt-1 flex flex-wrap items-center gap-2">{replayRoleText(item, task.assigneeName)}<Deadline task={task} /></p>
      </div>
      {mine && <SupplementForm key={item.version} item={item} onChanged={onChanged} />}
      {item.supplementReplies.length > 0 && <Disclosure title="补检回复" count={item.supplementReplies.length} defaultOpen>
        <ol className="timeline">{item.supplementReplies.map((reply, i) => (
          <li key={i} className="space-y-1 text-[13px]">
            <div className="font-medium">{replayRoleText(item, reply.analyst)}</div>
            <time dateTime={reply.at} className="muted block">{formatDate(reply.at)}</time>
            <p className="text-ink-2"><span className="text-ink-3">已查　</span>{reply.checked}</p>
            <p className="text-ink-2">{reply.reply}</p>
            {reply.sourceId && <LinkButton onClick={() => onLocate(reply.sourceId)}>查看新增依据</LinkButton>}
          </li>
        ))}</ol>
      </Disclosure>}
    </Card>
  )
}

function SupplementForm({ item, onChanged }) {
  const { ws, notify } = useWorkspace()
  const guard = useConflict(onChanged)
  const { values, bind, bindCheck, clear } = useDraft(`${item.id}:supplement-form`, {})
  return (
    <Form id="supplement-form" onSubmit={(body, fields) => guard(async () => {
      const result = await post(`/api/events/${item.id}/supplement`, {
        expectedVersion: item.version, minutes: body.minutes, checked: body.checked, reply: body.reply,
        material: body.outcome === 'found' ? materialFields(fields) : undefined, recheck: fields.has('recheck')
      })
      clear()
      await onChanged(result.resubmitted)
      notify(result.recheckError || (result.runId ? '已补交依据并启动核查' : result.resubmitted ? '已补交依据，原事件已回到待审' : '已记录补检进展'),
        result.recheckError ? 'danger' : 'ok')
    })}>
      <TextArea label="已查来源" maxLength={1500} required {...bind('checked')} />
      <TextArea label="补检结果" maxLength={1500} required {...bind('reply')} />
      <Select label="是否取得可复核材料" required options={{ '': '请选择', missing: '仍缺材料，记录进展', found: '已取得，送回复核' }} {...bind('outcome')} />
      {values.outcome === 'found' && <fieldset className="stack animate-fade-up">
        <MaterialFields bind={bind} />
        {ws.agent?.canRun && <Check label="基于新材料自动核查" {...bindCheck('recheck')} />}
      </fieldset>}
      <MinutesField {...bind('minutes')} />
      <Submit className="w-full">提交补检结果</Submit>
    </Form>
  )
}
