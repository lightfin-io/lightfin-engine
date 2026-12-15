import { type FormEvent, useCallback, useEffect, useState } from 'react'

import { CopyButton } from '../../components/CopyButton'
import {
  type Purpose,
  finishSignIn,
  newCredentials,
  signOut,
  supportsKeyAuth,
} from '../../keyAuth'
import { AppShell } from '../shell/AppShell'

type Session = {
  enabled: boolean
  account: string | null
  setup_required: boolean
}

const button =
  'rounded-md border border-line bg-panel-heading px-3 py-2 text-sm font-medium hover:border-muted disabled:opacity-45'
const input =
  'w-full rounded-md border border-line bg-canvas px-3 py-2 text-ink'
const labels = {
  sign_in: 'Sign in',
  enroll: 'Set up account',
  recover: 'Recover account',
} as const

export function AccountGate() {
  const [session, setSession] = useState<Session>()
  const [message, setMessage] = useState('')
  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/auth', {
        cache: 'no-store',
        signal: AbortSignal.timeout(4_000),
      })
      if (!response.ok) throw new Error()
      setSession(await response.json())
      setMessage('')
    } catch {
      setMessage('Lightfin sign-in is unavailable. Try again.')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!session?.account) return
    const timer = window.setInterval(() => void refresh(), 30_000)
    return () => window.clearInterval(timer)
  }, [refresh, session?.account])

  if (session && !session.enabled) return <AppShell notice={message} />
  if (session?.account)
    return (
      <AppShell
        account={session.account}
        notice={message}
        onSignOut={async () => {
          try {
            await signOut()
            await refresh()
          } catch {
            setMessage('Could not sign out. Try again.')
          }
        }}
      />
    )
  return (
    <main className="mx-auto max-w-2xl px-5 py-12">
      <h1 className="mb-6 text-3xl font-bold">Lightfin Admin</h1>
      {session ? (
        <SignIn
          key={String(session.setup_required)}
          setupRequired={session.setup_required}
          signedIn={refresh}
        />
      ) : message ? (
        <>
          <p role="alert" className="mb-3 text-warning">
            {message}
          </p>
          <button className={button} onClick={() => void refresh()}>
            Try again
          </button>
        </>
      ) : (
        <p role="status" className="text-muted">
          Checking sign-in status…
        </p>
      )}
    </main>
  )
}

function SignIn({
  signedIn,
  setupRequired,
}: {
  signedIn: () => Promise<void>
  setupRequired: boolean
}) {
  const [purpose, setPurpose] = useState<Purpose>(
    setupRequired ? 'setup' : 'sign_in',
  )
  const [account, setAccount] = useState('')
  const [credential, setCredential] = useState('')
  const [created, setCreated] = useState<ReturnType<typeof newCredentials>>()
  const [positions, setPositions] = useState<number[]>([])
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState('')
  const supported = supportsKeyAuth()
  const credentialLabel = {
    sign_in: 'Sign-in phrase',
    setup: 'One-time setup code',
    enroll: 'Invitation code',
    recover: 'Recovery code',
  }[purpose]

  function choose(next: Purpose) {
    setPurpose(next)
    setCredential('')
    setCreated(undefined)
    setConfirming(false)
    setMessage('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')
    if (!supported || sending) return
    if (purpose !== 'sign_in' && !created) {
      setCreated(newCredentials())
      const [first, offset] = crypto.getRandomValues(new Uint8Array(2))
      const position = first % 24
      setPositions(
        [position, (position + 1 + (offset % 23)) % 24].sort((a, b) => a - b),
      )
      return
    }
    if (created && !confirming) {
      setConfirming(true)
      return
    }
    if (created) {
      const form = new FormData(event.currentTarget)
      if (
        positions.some(
          position =>
            String(form.get(`word-${position}`) ?? '')
              .trim()
              .toLowerCase() !== created.words[position],
        )
      ) {
        setMessage(
          'Those words do not match. Check the saved phrase and try again.',
        )
        return
      }
    }
    setSending(true)
    try {
      await finishSignIn(purpose, account.trim(), credential.trim(), created)
      setCredential('')
      setCreated(undefined)
      setConfirming(false)
      await signedIn()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not sign in.')
    } finally {
      setSending(false)
    }
  }

  const step = !created ? 0 : confirming ? 2 : 1
  const purposeHelp = {
    sign_in:
      'Enter the account ID and the 24-word phrase from enrollment. A session lasts eight hours and ends if the admin server restarts.',
    setup:
      'This creates the first invitation administrator. Market and recovery roles still come from the operator lists in admin.json.',
    enroll:
      'Use the account ID and the invitation code an administrator shared with you. You will then save a phrase that stays in your password manager.',
    recover:
      'Any one recovery code signs you in and replaces the phrase and the other codes. Save the new set before continuing. The previous session ends.',
  } as const

  return (
    <section className="space-y-5 rounded-md border border-line bg-panel p-5">
      {purpose === 'setup' ? (
        <div>
          <h2 className="font-semibold">Create the first administrator</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted">
            <li>
              On the admin host, read <code>setup-code</code> in the admin state
              directory. Share it only with the person enrolling.
            </li>
            <li>
              Choose the account ID exactly as it will appear in the market and
              recovery operator lists.
            </li>
            <li>
              Generate credentials in this browser, store them, and confirm two
              words to sign in.
            </li>
          </ol>
        </div>
      ) : (
        <nav aria-label="Account" className="flex flex-wrap gap-2">
          {(Object.keys(labels) as (keyof typeof labels)[]).map(action => (
            <button
              key={action}
              type="button"
              aria-pressed={purpose === action}
              disabled={sending}
              onClick={() => choose(action)}
              className={`${button} aria-pressed:border-positive`}
            >
              {labels[action]}
            </button>
          ))}
        </nav>
      )}
      <p className="text-sm text-muted">{purposeHelp[purpose]}</p>
      {purpose !== 'sign_in' && (
        <ol
          aria-label="Enrollment progress"
          className="flex flex-wrap gap-3 text-sm"
        >
          {['Account', 'Save credentials', 'Confirm phrase'].map(
            (label, index) => (
              <li
                key={label}
                aria-current={index === step ? 'step' : undefined}
                className={
                  index === step
                    ? 'font-semibold'
                    : index < step
                      ? 'text-positive'
                      : 'text-muted'
                }
              >
                {index + 1}. {label}
              </li>
            ),
          )}
        </ol>
      )}
      {setupRequired && !created && (
        <button
          type="button"
          className={button}
          disabled={sending}
          onClick={() => choose(purpose === 'setup' ? 'enroll' : 'setup')}
        >
          {purpose === 'setup'
            ? 'Use an invitation'
            : 'Set up first administrator'}
        </button>
      )}
      {!supported && (
        <p role="alert" className="text-warning">
          Key sign-in requires HTTPS and a browser with ML-DSA Web Crypto
          support. Open this dashboard on its configured HTTPS origin in a
          current Chromium browser.
        </p>
      )}
      <form className="grid gap-4" onSubmit={submit} autoComplete="off">
        {!created && (
          <>
            <label className="grid gap-1 text-sm text-muted">
              Account ID
              <input
                className={input}
                value={account}
                required
                maxLength={256}
                onChange={event => setAccount(event.target.value)}
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                placeholder="alice@example.com"
              />
            </label>
            <label className="grid gap-1 text-sm text-muted">
              {credentialLabel}
              <input
                className={input}
                type="password"
                value={credential}
                required
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                onChange={event => setCredential(event.target.value)}
              />
            </label>
          </>
        )}
        {created && (
          <p className="text-sm">
            Account ID <span className="font-mono">{account.trim()}</span>
          </p>
        )}
        {created && !confirming && (
          <div className="grid gap-4">
            <div>
              <h2 className="font-semibold">Save your sign-in phrase</h2>
              <p className="my-2 text-sm text-muted">
                Save these 24 words in order in your password manager. You will
                enter the full phrase to sign in later. Lightfin cannot show
                them again.
              </p>
              <ol
                aria-label="Sign-in phrase"
                className="grid list-inside list-decimal grid-cols-2 gap-1 rounded-md bg-canvas p-3 font-mono text-sm sm:grid-cols-3"
              >
                {created.words.map((word, index) => (
                  <li key={index}>{word}</li>
                ))}
              </ol>
              <div className="mt-3">
                <CopyButton
                  text={created.words.join(' ')}
                  label="Copy phrase"
                />
              </div>
            </div>
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Save your recovery codes</h2>
                <CopyButton
                  text={created.recovery.join('\n')}
                  label="Copy recovery codes"
                />
              </div>
              {created.recovery.map((code, index) => (
                <label key={index} className="grid gap-1 text-sm text-muted">
                  Recovery code {index + 1}
                  <input
                    className={`${input} font-mono`}
                    readOnly
                    value={code}
                    aria-describedby="recovery-code-help"
                  />
                </label>
              ))}
            </div>
            <p id="recovery-code-help" className="text-sm text-muted">
              Store these separately from the phrase. Any one code recovers the
              account and replaces the whole set.
            </p>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" required />I saved the sign-in phrase and
              recovery codes.
            </label>
          </div>
        )}
        {created && confirming && (
          <div className="grid gap-3">
            <div>
              <h2 className="font-semibold">Check your saved phrase</h2>
              <p className="mt-1 text-sm text-muted">
                Type the two numbered words from the phrase you just saved. This
                checks the copy before the account is created.
              </p>
            </div>
            {positions.map(position => (
              <label key={position} className="grid gap-1 text-sm text-muted">
                Word {position + 1}
                <input
                  className={input}
                  name={`word-${position}`}
                  type="text"
                  required
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                />
              </label>
            ))}
            <button
              type="button"
              className={`${button} justify-self-start`}
              onClick={() => setConfirming(false)}
            >
              Show phrase again
            </button>
          </div>
        )}
        {message && (
          <p role="alert" className="text-sm text-warning">
            {message}
          </p>
        )}
        {created && !sending && (
          <button
            type="button"
            className={`${button} justify-self-start`}
            onClick={() => {
              setCreated(undefined)
              setConfirming(false)
              setMessage('')
            }}
          >
            Back to account details
          </button>
        )}
        <button
          className={`${button} justify-self-start`}
          disabled={!supported || sending}
        >
          {sending
            ? 'Verifying…'
            : purpose === 'sign_in'
              ? 'Sign in'
              : !created
                ? 'Generate credentials'
                : confirming
                  ? 'Confirm and sign in'
                  : 'Check saved phrase'}
        </button>
      </form>
    </section>
  )
}
