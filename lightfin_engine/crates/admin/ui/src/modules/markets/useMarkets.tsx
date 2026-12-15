import {
  type FormEvent,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'

import { useAttention } from '../shell/attention'
import {
  type Action,
  type MarketView,
  type Submission,
  listing,
  marketAttention,
} from './model'

type MarketsState = {
  view: MarketView | undefined
  offline: boolean
  visible: boolean
  pending: boolean
  disabled: boolean
  sending: boolean
  message: string
  submission: Submission | undefined
  submit: (request: Submission) => Promise<void>
  approve: (id: string) => Promise<void>
  start: (action: Action) => void
  list: (event: FormEvent<HTMLFormElement>) => void
}

const MarketsContext = createContext<MarketsState | null>(null)

function useMarketsState(): MarketsState {
  const [view, setView] = useState<MarketView>()
  const [offline, setOffline] = useState(false)
  const [submission, setSubmission] = useState<Submission>()
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState('')
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++revision.current
    try {
      const response = await fetch('/api/markets', {
        cache: 'no-store',
        signal: AbortSignal.timeout(4_000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const result: MarketView = await response.json()
      if (current === revision.current) {
        setView(result)
        setOffline(false)
      }
    } catch {
      if (current === revision.current) setOffline(true)
    }
  }, [])
  useEffect(() => {
    let timer: number
    let stopped = false
    async function poll() {
      await refresh()
      if (!stopped) timer = window.setTimeout(poll, 2_000)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      revision.current++
    }
  }, [refresh])

  const pending = view?.recent_actions.some(
    receipt => receipt.committed === null,
  )
  const disabled = offline || Boolean(pending || submission || sending)

  async function submit(request: Submission) {
    setSubmission(request)
    setSending(true)
    setMessage('')
    try {
      const response = await fetch('/api/markets/actions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': request.id,
        },
        body: JSON.stringify(request.action),
        signal: AbortSignal.timeout(4_000),
      })
      if (response.ok) {
        await refresh()
        setSubmission(undefined)
      } else {
        const body = await response.json().catch(() => null)
        setMessage(
          body?.error ?? `Operator API returned HTTP ${response.status}.`,
        )
        if (response.status < 500) setSubmission(undefined)
      }
    } catch {
      setMessage(
        'The submission could not be confirmed. Retry with the same request ID.',
      )
    } finally {
      setSending(false)
    }
  }

  async function approve(id: string) {
    setSending(true)
    setMessage('')
    try {
      const response = await fetch(
        `/api/markets/actions/${encodeURIComponent(id)}/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ approve: true }),
          signal: AbortSignal.timeout(4_000),
        },
      )
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        setMessage(
          body?.error ?? `Operator API returned HTTP ${response.status}.`,
        )
      }
      await refresh()
    } catch {
      setMessage(
        'The approval could not be confirmed. Check the action status.',
      )
    } finally {
      setSending(false)
    }
  }

  function start(action: Action) {
    if (disabled) return
    void submit({ id: crypto.randomUUID(), action })
  }

  function list(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      start({ action: 'list', definition: listing(event.currentTarget) })
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Invalid market definition.',
      )
    }
  }

  return {
    view,
    offline,
    visible: Boolean(view && (view.catalog_configured || view.can_manage)),
    pending: Boolean(pending),
    disabled,
    sending,
    message,
    submission,
    submit,
    approve,
    start,
    list,
  }
}

export function MarketsProvider({ children }: { children: React.ReactNode }) {
  const state = useMarketsState()
  useAttention('markets', state.view ? marketAttention(state.view) : [])
  return (
    <MarketsContext.Provider value={state}>{children}</MarketsContext.Provider>
  )
}

export function useMarkets() {
  const value = useContext(MarketsContext)
  if (!value) throw new Error('useMarkets must be used inside MarketsProvider')
  return value
}
