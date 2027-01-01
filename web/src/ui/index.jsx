import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { coverageTones, cx, statusTones, statuses } from '../lib/format.js'
import { Icon } from './Icon.jsx'

export { Icon }

export function Button({ variant = 'secondary', size, icon, iconRight, className, children, type = 'button', href, ...props }) {
  const classes = cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', !children && 'btn-icon', className)
  const content = <>{icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}{children}{iconRight && <Icon name={iconRight} size={14} />}</>
  if (href) return <a href={href} className={classes} {...props}>{content}</a>
  return <button type={type} className={classes} {...props}>{content}</button>
}

export function LinkButton({ className, children, arrow = true, ...props }) {
  return <button type="button" className={cx('link', className)} {...props}>{children}{arrow && <Icon name="right" size={13} />}</button>
}

export function External({ href, children, className, ...props }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className} {...props}>
      {children}<Icon name="external" size={12} className="ml-0.5 inline align-[-1px]" />
    </a>
  )
}

export function Badge({ tone = 'neutral', dot, pulse, icon, className, children, ...props }) {
  return (
    <span className={cx('badge', `tone-${tone}`, className)} {...props}>
      {dot && <i className={cx('size-1.5 rounded-full bg-current', pulse && 'animate-breathe')} />}
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  )
}

export const StatusBadge = ({ status }) => <Badge tone={statusTones[status] || 'neutral'} dot>{statuses[status]}</Badge>
export const CoverageBadge = ({ status }) => <Badge tone={coverageTones[status] || 'neutral'} dot pulse={status === '运行中'}>{status}</Badge>

export function Card({ title, icon, extra, children, className, bodyClass, flush, as: Tag = 'section', ...props }) {
  return (
    <Tag className={cx('card', className)} {...props}>
      {title && (
        <div className="card-head">
          <h2 className="card-title">{icon && <Icon name={icon} className="text-ink-3" />}{title}</h2>
          {extra && <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">{extra}</div>}
        </div>
      )}
      {flush ? children : <div className={cx('card-body', bodyClass)}>{children}</div>}
    </Tag>
  )
}

export function PageHeader({ title, description, children }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[22px] leading-tight font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-ink-3">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

const toneText = { accent: 'text-accent', ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', violet: 'text-violet-700', neutral: 'text-ink' }

export function Stat({ label, value, hint, tone = 'neutral', icon }) {
  return (
    <div className="card px-4 py-3.5">
      <dt className="flex items-center gap-1.5 text-[12.5px] text-ink-3">{icon && <Icon name={icon} size={14} />}{label}</dt>
      <dd className={cx('mt-1 text-2xl font-semibold tracking-tight', toneText[tone])}>{value}</dd>
      {hint && <dd className="muted">{hint}</dd>}
    </div>
  )
}

export function Metrics({ items }) {
  return (
    <dl className="flex flex-wrap items-center gap-1.5">
      {items.map(({ label, value, tone = 'neutral', onClick, active }) => {
        const inner = <>
          <dt className="flex items-center gap-1.5 text-[12.5px] text-ink-2"><i className={cx('size-1.5 rounded-full bg-current', toneText[tone])} />{label}</dt>
          <dd className="text-[14px] font-semibold">{value}</dd>
        </>
        const classes = cx('flex items-center gap-2 rounded-lg border px-2.5 py-1', active ? 'border-accent bg-accent-tint' : 'border-line bg-white shadow-card')
        return onClick
          ? <div key={label} role="button" tabIndex={0} aria-pressed={Boolean(active)} onClick={onClick}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick() } }}
              className={cx(classes, 'cursor-pointer transition hover:border-accent-line')}>{inner}</div>
          : <div key={label} className={classes}>{inner}</div>
      })}
    </dl>
  )
}

const calloutIcons = { accent: 'info', ok: 'checkCircle', warn: 'alert', danger: 'alert', neutral: 'info', violet: 'info' }

export function Callout({ tone = 'neutral', icon, title, children, className, ...props }) {
  return (
    <section className={cx('flex gap-2.5 rounded-lg border px-3.5 py-3 text-[13.5px]', `tone-${tone}`, className)} {...props}>
      <Icon name={icon || calloutIcons[tone]} className="mt-[3px]" />
      <div className="min-w-0 flex-1">
        {title && <h3 className="mb-0.5 font-semibold">{title}</h3>}
        <div className="space-y-1.5 text-ink-2">{children}</div>
      </div>
    </section>
  )
}

export function Empty({ icon = 'inbox', children, action, className }) {
  return (
    <div className={cx('flex flex-col items-center gap-3 px-6 py-10 text-center text-ink-3', className)}>
      <span className="grid size-10 place-items-center rounded-full bg-sunken"><Icon name={icon} size={20} /></span>
      <p className="max-w-md">{children}</p>
      {action && <div className="flex flex-wrap items-center justify-center gap-3">{action}</div>}
    </div>
  )
}

export function Skeleton({ rows = 3 }) {
  return (
    <div className="space-y-4" role="status" aria-label="正在载入">
      <div className="skeleton h-7 w-48" />
      <div className="grid gap-4 md:grid-cols-[280px_1fr]">
        <div className="card space-y-3 p-4">{[0, 1, 2].map(i => <div key={i} className="skeleton h-16" />)}</div>
        <div className="card space-y-3 p-5">
          <div className="skeleton h-6 w-2/3" />
          {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton h-24" />)}
        </div>
      </div>
    </div>
  )
}

export function Pager({ page, limit, total, onChange }) {
  const pages = Math.max(1, Math.ceil(total / limit))
  if (pages === 1) return null
  return (
    <nav aria-label="分页" className="flex items-center justify-center gap-3 border-t border-line px-3 py-2">
      <Button size="sm" variant="ghost" icon="chevronLeft" disabled={page === 1} onClick={() => onChange(page - 1)}>上一页</Button>
      <span className="muted">{page} / {pages} 页</span>
      <Button size="sm" variant="ghost" iconRight="chevronRight" disabled={page >= pages} onClick={() => onChange(page + 1)}>下一页</Button>
    </nav>
  )
}

export function Tabs({ tabs, value, onChange, label, className }) {
  return (
    <div role="tablist" aria-label={label} className={cx('inline-flex max-w-full gap-1 overflow-x-auto rounded-lg bg-sunken p-1', className)}>
      {tabs.map(tab => (
        <button key={tab.id} type="button" role="tab" aria-selected={value === tab.id} onClick={() => onChange(tab.id)}
          className={cx('flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition',
            value === tab.id ? 'bg-white text-ink shadow-sm' : 'text-ink-2 hover:text-ink')}>
          {tab.icon && <Icon name={tab.icon} size={14} />}{tab.label}
          {tab.count != null && <span className="rounded-full bg-slate-200/70 px-1.5 text-[11px] text-ink-2">{tab.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Disclosure({ title, count, icon, defaultOpen = false, children, className, plain }) {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  return (
    <div className={cx(!plain && 'rounded-lg border border-line bg-white', className)}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className={cx('flex w-full items-center gap-2 text-left text-[13.5px] font-medium text-ink-2 hover:text-ink', plain ? 'py-1' : 'px-3.5 py-2.5')}>
        <Icon name="chevronRight" size={14} className={cx('text-ink-3 transition-transform duration-150', open && 'rotate-90')} />
        {icon && <Icon name={icon} size={15} className="text-ink-3" />}
        <span className="flex-1">{title}</span>
        {count != null && <Badge>{count}</Badge>}
      </button>
      {/* Children stay mounted so collapsed fields still submit. */}
      <div id={id} hidden={!open} className={cx('animate-fade-up', plain ? 'pt-2' : 'border-t border-line px-3.5 py-3')}>
        <div className="space-y-3">{children}</div>
      </div>
    </div>
  )
}

/* ---------- Forms ---------- */

export function Field({ label, hint, className, children }) {
  return (
    <label className={cx('field', className)}>
      <span>{label}</span>
      {children}
      {hint && <span className="text-[12px] font-normal text-ink-3">{hint}</span>}
    </label>
  )
}

export const Input = ({ label, hint, className, ...props }) =>
  <Field label={label} hint={hint} className={className}><input {...props} defaultValue={props.value === undefined ? props.defaultValue ?? '' : undefined} /></Field>

export const TextArea = ({ label, hint, className, rows = 2, ...props }) =>
  <Field label={label} hint={hint} className={className}><textarea rows={rows} {...props} defaultValue={props.value === undefined ? props.defaultValue ?? '' : undefined} /></Field>

export function Options({ options }) {
  const entries = Array.isArray(options) ? options : Object.entries(options)
  return entries.map(([value, label]) => <option key={value} value={value}>{label}</option>)
}

export const Select = ({ label, hint, className, options, ...props }) =>
  <Field label={label} hint={hint} className={className}><select {...props}><Options options={options} /></select></Field>

export const Check = ({ label, className, ...props }) =>
  <label className={cx('check', className)}><input type="checkbox" {...props} /><span>{label}</span></label>

export const MinutesField = props => <Input label="操作耗时（分钟，可选）" name="minutes" type="number" min="0" max="1440" step="0.1" {...props} />

export function MaterialFields({ bind = name => ({ name }) }) {
  const f = key => bind(`material.${key}`)
  return <>
    <Input label="材料标题" required maxLength={500} {...f('title')} />
    <div className="grid-2">
      <Input label="材料编号" required maxLength={160} {...f('identifier')} />
      <Input label="版本或日期" required maxLength={160} {...f('version')} />
    </div>
    <Input label="原文定位" required maxLength={240} {...f('location')} />
    <Input label="原始链接" type="url" required maxLength={2000} placeholder="https://" {...f('url')} />
    <TextArea label="可用摘录" required maxLength={6000} rows={3} {...f('text')} />
  </>
}

export function FormSection({ title, children }) {
  return (
    <fieldset className="stack">
      <legend className="section-title mb-3">{title}</legend>
      {children}
    </fieldset>
  )
}

const FormContext = createContext({ busy: false })

export function Form({ onSubmit, children, className, submit, submitIcon, footer, ...props }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function handle(event) {
    event.preventDefault()
    event.stopPropagation()
    if (busy) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const body = Object.fromEntries(fields)
    if (body.minutes !== undefined) body.minutes = body.minutes === '' ? undefined : Number(body.minutes)
    setBusy(true)
    setError('')
    try {
      await onSubmit(body, fields, event.nativeEvent.submitter?.value, form)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <FormContext.Provider value={{ busy }}>
      <form onSubmit={handle} className={cx('stack', className)} aria-busy={busy} {...props}>
        {children}
        {error && <p className="form-error animate-fade-up" role="alert">{error}</p>}
        {(submit || footer) && <div className="flex flex-wrap items-center gap-2">
          {submit && <Submit icon={submitIcon}>{submit}</Submit>}{footer}
        </div>}
      </form>
    </FormContext.Provider>
  )
}

export function Submit({ variant = 'primary', disabled, ...props }) {
  const { busy } = useContext(FormContext)
  return <Button type="submit" variant={variant} disabled={busy || disabled} {...props} />
}

/* ---------- Overlays ---------- */

const focusable = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
const overlayStack = []

function useOverlay(onClose) {
  const ref = useRef(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const node = ref.current
    const previous = document.activeElement
    overlayStack.push(node)
    document.body.style.overflow = 'hidden'
    const visible = () => [...node.querySelectorAll(focusable)].filter(el => el.getClientRects().length)
    const first = node.querySelector('[data-autofocus]') || visible().find(el => el.matches('input, select, textarea')) || node
    first.focus({ preventScroll: true })
    function onKey(event) {
      if (overlayStack.at(-1) !== node) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        close.current()
      } else if (event.key === 'Tab') {
        const items = visible()
        if (!items.length) return
        const [head, tail] = [items[0], items.at(-1)]
        if (event.shiftKey && (document.activeElement === head || document.activeElement === node)) { event.preventDefault(); tail.focus() }
        else if (!event.shiftKey && document.activeElement === tail) { event.preventDefault(); head.focus() }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      overlayStack.splice(overlayStack.indexOf(node), 1)
      if (!overlayStack.length) document.body.style.overflow = ''
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return ref
}

export const overlayOpen = () => overlayStack.length > 0

export function Drawer({ title, description, onClose, wide, children }) {
  const ref = useOverlay(onClose)
  const id = useId()
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 animate-fade bg-slate-900/30 backdrop-blur-[2px]" onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
        className={cx('absolute flex flex-col bg-white shadow-float',
          'inset-x-0 bottom-0 max-h-[92vh] animate-slide-up rounded-t-2xl',
          'sm:inset-y-0 sm:right-0 sm:left-auto sm:max-h-none sm:w-full sm:animate-slide-in sm:rounded-none',
          wide ? 'sm:max-w-[720px]' : 'sm:max-w-[520px]')}>
        <header className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
          <div>
            <h2 id={id} className="text-[17px] font-semibold">{title}</h2>
            {description && <p className="mt-0.5 text-[13px] text-ink-3">{description}</p>}
          </div>
          <Button variant="ghost" size="sm" icon="close" aria-label="关闭" onClick={onClose} />
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
      </div>
    </div>, document.body)
}

export function Modal({ title, onClose, children, className }) {
  const ref = useOverlay(onClose)
  const id = useId()
  return createPortal(
    <div className="fixed inset-0 z-[60] grid place-items-center p-4">
      <div className="absolute inset-0 animate-fade bg-slate-900/30 backdrop-blur-[2px]" onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
        className={cx('relative w-full max-w-md animate-fade-up rounded-xl bg-white p-5 shadow-float', className)}>
        <h2 id={id} className="mb-2 text-[16px] font-semibold">{title}</h2>
        {children}
      </div>
    </div>, document.body)
}

/* ---------- Toasts and confirm/prompt dialogs ---------- */

const FeedbackContext = createContext(null)
export const useFeedback = () => useContext(FeedbackContext)

export function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const [dialog, setDialog] = useState(null)
  const seq = useRef(0)

  const dismiss = useCallback(id => setToasts(list => list.filter(toast => toast.id !== id)), [])
  const notify = useCallback((message, tone = 'ok') => {
    const id = ++seq.current
    setToasts(list => [...list.filter(toast => toast.message !== message).slice(-1), { id, message, tone }])
    setTimeout(() => dismiss(id), tone === 'danger' ? 6000 : 3200)
  }, [dismiss])
  const ask = useCallback(options => new Promise(resolve => setDialog({ ...options, resolve })), [])
  const [api] = useState(() => ({
    notify,
    fail: error => notify(error.message || String(error), 'danger'),
    confirm: (message, options) => ask({ message, title: '请确认', ...options }),
    prompt: (title, options) => ask({ title, input: true, ...options })
  }))

  function settle(value) {
    dialog.resolve(value)
    setDialog(null)
  }

  return (
    <FeedbackContext.Provider value={api}>
      {children}
      {dialog && (
        <Modal title={dialog.title} onClose={() => settle(null)}>
          <form className="stack" onSubmit={event => { event.preventDefault(); settle(dialog.input ? new FormData(event.currentTarget).get('value') : true) }}>
            {dialog.message && <p className="text-ink-2">{dialog.message}</p>}
            {dialog.input && <TextArea label={dialog.label || dialog.title} name="value" required rows={3} />}
            <div className="flex justify-end gap-2">
              <Button onClick={() => settle(null)}>取消</Button>
              <Button type="submit" variant={dialog.danger ? 'danger' : 'primary'} data-autofocus={dialog.input ? undefined : true}>{dialog.action || '确认'}</Button>
            </div>
          </form>
        </Modal>
      )}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-5 z-[70] flex flex-col items-center gap-2">
        {toasts.map(toast => (
          <div key={toast.id} className="pointer-events-auto flex max-w-sm animate-fade-up items-start gap-2.5 rounded-xl bg-shell px-4 py-3 text-[13.5px] text-white shadow-float">
            <Icon name={toast.tone === 'danger' ? 'alert' : 'checkCircle'} className={cx('mt-0.5', toast.tone === 'danger' ? 'text-rose-300' : 'text-emerald-300')} />
            <span className="flex-1">{toast.message}</span>
            <button type="button" aria-label="关闭提示" className="mt-0.5 text-slate-400 hover:text-white" onClick={() => dismiss(toast.id)}><Icon name="close" size={14} /></button>
          </div>
        ))}
      </div>
    </FeedbackContext.Provider>
  )
}

export function Avatar({ name, className }) {
  return <span aria-hidden="true" className={cx('grid size-7 shrink-0 place-items-center rounded-full bg-accent-tint text-[12px] font-semibold text-accent ring-1 ring-accent-line', className)}>
    {String(name || '?').trim().slice(0, 1).toUpperCase()}
  </span>
}

export function Stepper({ steps, step, onStep }) {
  return (
    <ol className="mb-6 flex gap-1">
      {steps.map((label, index) => (
        <li key={label} className="min-w-0 flex-1">
          <button type="button" aria-current={index === step ? 'step' : undefined} onClick={() => onStep(index)} className="group w-full text-left">
            <span className={cx('mb-2 block h-1 rounded-full transition-colors', index <= step ? 'bg-accent' : 'bg-sunken group-hover:bg-slate-300')} />
            <span className={cx('flex items-center gap-1.5 text-[12.5px] font-medium', index === step ? 'text-accent' : 'text-ink-3')}>
              <span className={cx('grid size-5 shrink-0 place-items-center rounded-full text-[11px]', index <= step ? 'bg-accent text-white' : 'bg-sunken')}>
                {index < step ? <Icon name="check" size={11} strokeWidth={3} /> : index + 1}</span>
              <span className="truncate max-sm:hidden">{label}</span>
            </span>
          </button>
        </li>
      ))}
    </ol>
  )
}
