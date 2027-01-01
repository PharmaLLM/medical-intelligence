import { useState } from 'react'
import { post } from '../lib/api.js'
import { cx, roleLabels } from '../lib/format.js'
import { useSession, useWorkspace } from '../lib/workspace.jsx'
import { Button, Form, Icon, Input, LinkButton } from '../ui/index.jsx'

const duties = { analyst: '运行检索、处理补检', reviewer: '核对原文并提交决定', signer: '签发简报' }

export function Guide({ compact }) {
  const { ws, allowed, hasRole, go, refresh, notify } = useWorkspace()
  const key = `mi:guide:${ws.actor?.username || 'guest'}`
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === 'hidden')
  const [open, setOpen] = useSession('guideOpen', !compact)
  if (!ws.agent || hidden) return null

  const replay = ws.agent.mode === 'replay'
  const missing = Object.keys(duties).filter(role => ws.actor && !hasRole(role))
  const progress = ws.progress || {}
  const run = (id, label) => allowed('admin', 'analyst') && <div className="mt-1.5"><LinkButton onClick={() => go('agent', { taskCardId: id })}>{label}</LinkButton></div>
  const steps = []
  if (ws.actor?.role === 'admin') steps.push({
    done: !missing.length, title: '建齐三个业务角色', wide: true,
    body: <div className="grid gap-3 md:grid-cols-3">{missing.map(role => (
      <Form key={role} className="rounded-lg border border-line bg-subtle p-3.5" submit={`创建 ${roleLabels[role]}`}
        onSubmit={async body => { await post('/api/accounts', { ...body, role }); await refresh(); notify('团队账号已创建') }}>
        <div><strong>{roleLabels[role]}</strong><p className="muted">{duties[role]}</p></div>
        <Input label="用户名" name="username" defaultValue={role} maxLength={40} required autoComplete="off" />
        <Input label="显示姓名" name="name" maxLength={60} required />
        <Input label="临时密码" name="password" type="password" minLength={12} maxLength={200} autoComplete="new-password" required placeholder="至少 12 位" />
      </Form>
    ))}</div>
  })
  if (replay) {
    steps.push({ done: Boolean(progress.NCT03574597), title: '跑通 SELECT 演练',
      body: <>SELECT 的肾脏论文发表于 2024 年 5 月，系统已带出 2024-05-01 至 2024-05-31。{run('NCT03574597', '去运行 SELECT')}</> })
    steps.push({ done: Boolean(progress.NCT02296125), title: '再试 FLAURA',
      body: <>FLAURA 最终总生存期论文发表于 2019 年 11 月，沿用 2024 年窗口会零命中。选中后窗口自动切换为 2019-11。{run('NCT02296125', '去运行 FLAURA')}</> })
  } else {
    steps.push({ done: Boolean(ws.baselined?.length), title: '确认基线',
      body: <>由医学复核人或签发人在证据库登记上期结果。没有基线时，首批结果会标为“建立基线”。<div className="mt-1.5"><LinkButton onClick={() => go('evidence')}>去证据库</LinkButton></div></> })
    steps.push({ done: Object.keys(progress).length > 0, title: '完成第一次在线检索',
      body: <>先在任务卡上试检，确认已知论文能被命中。<div className="mt-1.5"><LinkButton onClick={() => go('monitor')}>去监测与来源</LinkButton></div></> })
  }
  steps.push({ done: Object.values(progress).includes('published'), title: '复核并签发',
    body: '医学复核人登录后点击数字核对原文并提交决定，签发人再到「医学简报」签发。管理员不能代替这两个角色。' })
  const done = steps.filter(step => step.done).length
  if (done === steps.length) return null

  return (
    <section className="card mb-4 overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-4 py-2.5">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex flex-1 items-center gap-2.5 text-left">
          <Icon name="compass" className="text-accent" />
          <h2 className="font-semibold">上手向导 · {replay ? '离线演练模式' : '在线模式'}</h2>
          <span className="h-1.5 w-20 overflow-hidden rounded-full bg-sunken"><span className="block h-full rounded-full bg-accent" style={{ width: `${done / steps.length * 100}%` }} /></span>
          <span className="muted">{done}/{steps.length}</span>
          <Icon name="chevronDown" size={14} className={cx('text-ink-3 transition-transform', open && 'rotate-180')} />
        </button>
        <Button size="sm" variant="ghost" onClick={() => { localStorage.setItem(key, 'hidden'); setHidden(true) }}>不再显示</Button>
      </div>
      {open && <div className="animate-fade-up border-t border-line p-4">
        <p className="muted mb-3">{replay ? '当前使用封存的历史材料，结果只用于培训和回归，不计入试点。' : '当前从 PubMed 和 ClinicalTrials.gov 等在线来源取证。'}</p>
        <ol className="grid gap-4 md:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.title} className={cx('flex gap-3', step.wide && !step.done && 'md:col-span-3')}>
              <span className={cx('grid size-6 shrink-0 place-items-center rounded-full text-[12px] font-semibold',
                step.done ? 'bg-ok text-white' : 'bg-accent-tint text-accent ring-1 ring-accent-line')}>
                {step.done ? <Icon name="check" size={13} strokeWidth={2.5} /> : index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <strong className={cx('font-medium', step.done && 'text-ink-3')}>{step.title}</strong>
                {!step.done && <div className={cx('text-[13px] text-ink-2', step.wide ? 'mt-2' : 'mt-0.5')}>{step.body}</div>}
              </div>
            </li>
          ))}
        </ol>
      </div>}
    </section>
  )
}
