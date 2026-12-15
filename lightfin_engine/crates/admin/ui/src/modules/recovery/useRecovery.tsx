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
import { useClusterStatus } from '../shell/clusterStatus'
import {
  type LaunchRequest,
  type PlanKind,
  type RecoveryView,
  recoveryAttention,
  terminal,
} from './model'

type RecoveryState = {
  view: RecoveryView | undefined
  present: boolean
  offline: boolean
  plan: string
  setPlan: (plan: string) => void
  pending: LaunchRequest | undefined
  sending: boolean
  message: string
  disabled: boolean
  quorumHeld: boolean | undefined
  selectedKind: PlanKind | undefined
  launch: (event: FormEvent<HTMLFormElement>) => void
  submit: (
    path: string,
    body: unknown,
    request?: LaunchRequest,
  ) => Promise<void>
  refresh: () => Promise<void>
  unavailable: (name: string, kind: PlanKind | undefined) => boolean
}

const RecoveryContext = createContext<RecoveryState | null>(null)

function useRecoveryState(): RecoveryState {
  const { status } = useClusterStatus()
  const sample = status?.sample
  const [view, setView] = useState<RecoveryView>()
  const [offline, setOffline] = useState(false)
  const [plan, setPlan] = useState('')
  const [pending, setPending] = useState<LaunchRequest>()
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState('')
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++revision.current
    try {
      const response = await fetch('/api/recovery', {
        cache: 'no-store',
        signal: AbortSignal.timeout(4_000),
      })
      if (response.status === 403 || response.status === 404) {
        if (current === revision.current) setView(undefined)
        return
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const result: RecoveryView = await response.json()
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

  async function submit(path: string, body: unknown, request?: LaunchRequest) {
    setSending(true)
    setMessage('')
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(request && { 'Idempotency-Key': request.id }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(4_000),
      })
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        setMessage(
          error?.error ?? `Recovery API returned HTTP ${response.status}.`,
        )
      }
      if (request && response.status < 500) setPending(undefined)
      await refresh()
    } catch {
      setMessage(
        request
          ? 'The launch could not be confirmed. Retry with the same request ID.'
          : 'The approval could not be confirmed. Check the job status.',
      )
    } finally {
      setSending(false)
    }
  }

  function launch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const request = pending ?? { id: crypto.randomUUID(), plan }
    setPending(request)
    void submit('/api/recovery/jobs', { plan: request.plan }, request)
  }

  const activeJobs = view?.jobs.filter(job => !terminal.has(job.phase)) ?? []
  const active = new Set(activeJobs.map(job => job.plan))
  const ingressBusy = activeJobs.some(job => job.kind !== 'rebuild_projection')

  return {
    view,
    present: Boolean(view),
    offline,
    plan,
    setPlan,
    pending,
    sending,
    message,
    disabled: offline || sending || !view?.available,
    quorumHeld: sample ? sample.leader_id !== null : undefined,
    selectedKind: view?.plans.find(option => option.name === plan)?.kind,
    launch,
    submit,
    refresh,
    unavailable: (name, kind) =>
      active.has(name) || (kind !== 'rebuild_projection' && ingressBusy),
  }
}

export function RecoveryProvider({ children }: { children: React.ReactNode }) {
  const state = useRecoveryState()
  useAttention('recovery', state.view ? recoveryAttention(state.view) : [])
  return (
    <RecoveryContext.Provider value={state}>
      {children}
    </RecoveryContext.Provider>
  )
}

export function useRecovery() {
  const value = useContext(RecoveryContext)
  if (!value)
    throw new Error('useRecovery must be used inside RecoveryProvider')
  return value
}
