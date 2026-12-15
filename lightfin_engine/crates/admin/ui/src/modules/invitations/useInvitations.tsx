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
import { type Invitation, invitationAttention } from './model'

const endpoint = '/api/auth/invitations'

type InvitationsState = {
  invitations: Invitation[] | undefined
  present: boolean
  account: string | undefined
  target: string
  setTarget: (value: string) => void
  grant: boolean
  setGrant: (value: boolean) => void
  issued: { id: string; code: string } | undefined
  setIssued: (issued: { id: string; code: string }) => void
  sending: boolean
  offline: boolean
  message: string
  showHistory: boolean
  toggleHistory: () => void
  disabled: boolean
  request: (event: React.SubmitEvent<HTMLFormElement>) => void
  submit: (
    path: string,
    onSuccess: (response: Response) => void | Promise<void>,
    body?: unknown,
  ) => Promise<void>
}

const InvitationsContext = createContext<InvitationsState | null>(null)

function useInvitationsState(account: string | undefined): InvitationsState {
  const [invitations, setInvitations] = useState<Invitation[]>()
  const [target, setTarget] = useState('')
  const [grant, setGrant] = useState(false)
  const [issued, setIssued] = useState<{ id: string; code: string }>()
  const [sending, setSending] = useState(false)
  const [offline, setOffline] = useState(false)
  const [message, setMessage] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const revision = useRef(0)

  const refresh = useCallback(async () => {
    if (!account) return
    const current = ++revision.current
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4_000),
      })
      if (response.status === 401 || response.status === 403) {
        if (current === revision.current) {
          setInvitations(undefined)
          setIssued(undefined)
        }
        return
      }
      if (!response.ok) throw new Error()
      const rows: Invitation[] = await response.json()
      if (current === revision.current) {
        setInvitations(rows)
        setOffline(false)
      }
    } catch {
      if (current === revision.current) setOffline(true)
    }
  }, [account])

  useEffect(() => {
    if (!account) {
      setInvitations(undefined)
      return
    }
    let timer: number
    let stopped = false
    async function poll() {
      await refresh()
      if (!stopped) timer = window.setTimeout(poll, 3_000)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      revision.current++
    }
  }, [account, refresh])

  async function submit(
    path: string,
    onSuccess: (response: Response) => void | Promise<void>,
    body?: unknown,
  ) {
    setSending(true)
    setMessage('')
    try {
      const response = await fetch(endpoint + path, {
        method: 'POST',
        headers:
          body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(4_000),
      })
      if (response.ok) {
        await onSuccess(response)
      } else {
        const error = await response.json().catch(() => null)
        setMessage(
          error?.error ?? `Invitation API returned HTTP ${response.status}.`,
        )
      }
      await refresh()
    } catch {
      setMessage(
        'The invitation change could not be confirmed. Check its status and retry.',
      )
    } finally {
      setSending(false)
    }
  }

  function request(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    void submit(
      '',
      () => {
        setTarget('')
        setGrant(false)
      },
      { account: target.trim(), grants_invitations: grant },
    )
  }

  return {
    invitations,
    present: Boolean(invitations),
    account,
    target,
    setTarget,
    grant,
    setGrant,
    issued,
    setIssued,
    sending,
    offline,
    message,
    showHistory,
    toggleHistory: () => setShowHistory(current => !current),
    disabled: sending || offline,
    request,
    submit,
  }
}

export function InvitationsProvider({
  account,
  children,
}: {
  account?: string
  children: React.ReactNode
}) {
  const state = useInvitationsState(account)
  useAttention(
    'invitations',
    state.invitations && account
      ? invitationAttention(state.invitations, account)
      : [],
  )
  return (
    <InvitationsContext.Provider value={state}>
      {children}
    </InvitationsContext.Provider>
  )
}

export function useInvitations() {
  const value = useContext(InvitationsContext)
  if (!value)
    throw new Error('useInvitations must be used inside InvitationsProvider')
  return value
}
