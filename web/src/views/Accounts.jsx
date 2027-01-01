import { useState } from 'react'
import { patch, post, request } from '../lib/api.js'
import { roleLabels } from '../lib/format.js'
import { useData, useWorkspace } from '../lib/workspace.jsx'
import { Avatar, Badge, Button, Callout, Card, Drawer, Form, Icon, Input, PageHeader, Select, Submit } from '../ui/index.jsx'
import { Loaded } from '../ui/shared.jsx'

const flow = [
  ['search', 'BD 人员', '运行检索、核对材料并处理补检'],
  ['locate', '医学复核人', '对照原文核对数字并提交决定'],
  ['send', '签发人', '发布可追溯到原文的医学简报']
]

export function Login({ health: { setupRequired = false, mode, issues = [] }, onEnter }) {
  const modeText = mode && `当前为${mode === 'replay' ? '离线演练模式，使用封存的历史材料' : '在线模式，从公开来源取证'}。`
  async function enter(body) {
    await post(setupRequired ? '/api/setup' : '/api/login', body)
    await onEnter()
  }
  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden flex-col justify-between gap-10 overflow-hidden bg-shell p-12 text-white lg:flex">
        <div aria-hidden="true" className="absolute -top-40 -right-40 size-[520px] rounded-full bg-blue-600/25 blur-3xl" />
        <div aria-hidden="true" className="absolute -bottom-48 -left-24 size-[420px] rounded-full bg-teal-500/15 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-xl bg-white/10 ring-1 ring-white/20"><Icon name="brand" size={18} /></span>
          <div className="leading-tight"><strong className="block">医学情报工作台</strong><span className="text-[11px] tracking-[0.18em] text-slate-400">MEDICAL INTELLIGENCE</span></div>
        </div>
        <div className="relative max-w-lg">
          <h2 className="text-[34px] leading-snug font-semibold tracking-tight">每一条结论，<br />都能回到原文。</h2>
          <p className="mt-4 text-[15px] leading-7 text-slate-300">为 BD 与医学团队持续监测文献、试验登记、会议及企业动态，把新证据变成可复核、可签发的判断。</p>
          <ol className="mt-10 space-y-0">
            {flow.map(([icon, role, duty], index) => (
              <li key={role} className="relative flex gap-4 pb-7 last:pb-0">
                {index < flow.length - 1 && <span aria-hidden="true" className="absolute top-10 bottom-0 left-5 w-px bg-white/15" />}
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/10 text-blue-200 ring-1 ring-white/15"><Icon name={icon} size={18} /></span>
                <div><div className="font-medium">{role}</div><div className="text-[13px] text-slate-400">{duty}</div></div>
              </li>
            ))}
          </ol>
        </div>
        <p className="relative flex items-center gap-2 text-[13px] text-slate-400">
          <i className={`size-2 rounded-full ${mode === 'live' ? 'bg-emerald-400' : 'bg-slate-400'}`} />{modeText || '团队工作区'}
        </p>
      </aside>

      <main className="grid place-items-center bg-canvas p-6 lg:bg-white">
        <div className="w-full max-w-sm animate-fade-up rounded-2xl border border-line bg-white p-7 shadow-card lg:border-0 lg:p-0 lg:shadow-none">
          <span className="mb-5 grid size-10 place-items-center rounded-xl bg-shell text-white lg:hidden"><Icon name="brand" size={18} /></span>
          <h1 className="text-2xl font-semibold tracking-tight">{setupRequired ? '初始化工作台' : '登录工作台'}</h1>
          <p className="mt-2 mb-6 text-ink-3">{setupRequired
            ? '首次使用请设置管理员密码。随后用 admin 登录，创建 BD、复核和签发账号。'
            : '管理员建账号，BD 人员运行检索，医学复核人核对原文，签发人发布周报。'}</p>
          {modeText && <p className="muted mb-4 lg:hidden">{modeText}</p>}
          {issues.length > 0 && <Callout tone="warn" className="mb-5">{issues.map(issue => <p key={issue}>{issue}</p>)}</Callout>}
          <Form onSubmit={enter} className="gap-4">
            {setupRequired
              ? <Input label="管理员密码" hint="至少 12 位" name="password" type="password" minLength={12} maxLength={200} autoComplete="new-password" required autoFocus />
              : <>
                <Input label="用户名" name="username" autoComplete="username" maxLength={40} required autoFocus />
                <Input label="密码" name="password" type="password" autoComplete="current-password" maxLength={200} required />
              </>}
            <Submit className="mt-1 h-10 w-full">{setupRequired ? '创建管理员并进入' : '登录'}</Submit>
          </Form>
          {!setupRequired && <p className="muted mt-6">忘记密码请联系管理员重置。</p>}
        </div>
      </main>
    </div>
  )
}

const roleTones = { admin: 'neutral', analyst: 'accent', reviewer: 'ok', signer: 'violet' }

export function Accounts() {
  const { hasRole, refresh, notify, fail } = useWorkspace()
  const resource = useData(() => request('/api/accounts'), [])
  const [drawer, setDrawer] = useState(null)
  const { analyst, reviewer, signer } = roleLabels
  const reload = () => Promise.all([refresh(), resource.reload()])
  const close = () => setDrawer(null)

  async function toggle(account) {
    try {
      await patch(`/api/accounts/${account.username}`, { active: !account.active })
      await reload()
      notify(account.active ? '账号已停用' : '账号已启用')
    } catch (error) { fail(error) }
  }

  return <>
    <PageHeader title="团队账号" description="为 BD 人员、医学复核人和签发人配置账号。">
      <Button variant="primary" icon="plus" onClick={() => setDrawer({})}>创建账号</Button>
    </PageHeader>
    <Loaded resource={resource}>{accounts => (
      <Card title="账号列表" icon="users" extra={`${accounts.length} 个账号`} flush className="overflow-hidden">
        <ul className="divide-y divide-line">
          {accounts.map(account => (
            <li key={account.username} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
              <Avatar name={account.name} className="size-9 text-sm" />
              <div className="min-w-40 flex-1">
                <div className="flex items-center gap-2 font-medium">{account.name}<Badge tone={roleTones[account.role]}>{roleLabels[account.role]}</Badge></div>
                <div className="muted">{account.username}</div>
              </div>
              <Badge tone={account.active ? 'ok' : 'neutral'} dot>{account.active ? '启用中' : '已停用'}</Badge>
              {account.role !== 'admin' && <div className="flex gap-2">
                <Button size="sm" icon="key" onClick={() => setDrawer({ account })}>重置密码</Button>
                <Button size="sm" variant="ghost" onClick={() => toggle(account)}>{account.active ? '停用账号' : '启用账号'}</Button>
              </div>}
            </li>
          ))}
        </ul>
      </Card>
    )}</Loaded>

    {drawer && !drawer.account && (
      <Drawer title="创建账号" onClose={close}>
        <Form submit="创建账号" onSubmit={async body => { await post('/api/accounts', body); await reload(); close(); notify('团队账号已创建') }}>
          <Input label="用户名" name="username" maxLength={40} required autoComplete="off" />
          <Input label="显示姓名" name="name" maxLength={60} required />
          <Select label="角色" name="role" options={{ analyst, reviewer, signer }}
            defaultValue={['analyst', 'reviewer', 'signer'].find(role => !hasRole(role)) || 'analyst'} />
          <Input label="临时密码" hint="至少 12 位" name="password" type="password" minLength={12} maxLength={200} autoComplete="new-password" required />
        </Form>
      </Drawer>
    )}
    {drawer?.account && (
      <Drawer title="重置密码" description={`${drawer.account.name} · ${drawer.account.username}`} onClose={close}>
        <Form submit="更新密码" onSubmit={async ({ password }) => {
          await patch(`/api/accounts/${drawer.account.username}`, { password })
          await resource.reload(); close(); notify('密码已更新，旧会话已退出')
        }}>
          <Input label="新密码" hint="至少 12 位。更新后该账号的旧会话会退出。" name="password" type="password" minLength={12} maxLength={200} autoComplete="new-password" required />
        </Form>
      </Drawer>
    )}
  </>
}
