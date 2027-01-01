import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useFeedback } from '../ui/index.jsx'
import { taskWindow } from './format.js'

export const WorkspaceContext = createContext(null)
export const useWorkspace = () => useContext(WorkspaceContext)

export function derive(ws) {
  const study = id => ws.studies[id] || { name: id || '', domain: '' }
  return {
    allowed: (...roles) => !ws.actor || roles.includes(ws.actor.role),
    hasRole: role => (ws.team || []).some(account => account.role === role),
    study,
    taskOptions: Object.fromEntries(ws.taskCards.filter(card => card.active)
      .map(card => [card.id, `${study(card.study).name} · ${card.question}（v${card.version}）`])),
    domains: Object.fromEntries([...new Set(Object.values(ws.studies).map(item => item.domain))].sort().map(domain => [domain, domain])),
    windowFor: card => taskWindow(ws.agent, card)
  }
}

// Loads view data; keeps the previous result on screen while reloading.
export function useData(load, deps) {
  const [state, setState] = useState({ data: undefined, error: undefined, loading: true })
  const ticket = useRef(0)
  const loader = useRef(load)
  loader.current = load
  const { fail } = useFeedback()

  const reload = useCallback(async () => {
    const mine = ++ticket.current
    setState(prev => ({ ...prev, loading: true }))
    try {
      const data = await loader.current()
      if (mine === ticket.current) setState({ data, error: undefined, loading: false })
      return data
    } catch (error) {
      if (mine !== ticket.current) return undefined
      setState(prev => {
        return { ...prev, error, loading: false }
      })
      fail(error)
    }
  }, [fail])

  useEffect(() => {
    reload()
    return () => { ticket.current++ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  const mutate = useCallback(update => setState(prev => prev.data ? { ...prev, data: update(prev.data) } : prev), [])
  return { ...state, reload, mutate }
}

// UI state that survives switching between views within a session.
export function useSession(key, initial) {
  const { session } = useWorkspace()
  const [value, setValue] = useState(() => key in session ? session[key] : initial)
  const set = useCallback(next => {
    session[key] = next
    setValue(next)
  }, [key, session])
  return [value, set]
}

export function useDraft(id, initial) {
  const { ws } = useWorkspace()
  const key = `mi:${ws.actor?.username ?? 'guest'}:${id}`
  const [values, setValues] = useState(() => {
    try {
      return { ...initial, ...JSON.parse(sessionStorage.getItem(key)) }
    } catch {
      return initial
    }
  })
  const update = useCallback(changes => setValues(prev => {
    const next = { ...prev, ...(typeof changes === 'function' ? changes(prev) : changes) }
    sessionStorage.setItem(key, JSON.stringify(next))
    return next
  }), [key])
  const bind = name => ({ name, value: values[name] ?? '', onChange: event => update({ [name]: event.target.value }) })
  const bindCheck = name => ({ name, checked: Boolean(values[name]), onChange: event => update({ [name]: event.target.checked }) })
  return { values, update, bind, bindCheck, clear: () => sessionStorage.removeItem(key) }
}
