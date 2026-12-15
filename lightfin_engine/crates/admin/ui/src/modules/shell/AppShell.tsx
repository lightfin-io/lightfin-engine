import { Redirect, Route, Switch } from 'wouter'

import { Badge } from '../../components/Badge'
import { Button } from '../../components/Button'
import { ClusterPage } from '../../pages/ClusterPage'
import { InvitationsPage } from '../../pages/InvitationsPage'
import { MarketsPage } from '../../pages/MarketsPage'
import { RecoveryPage } from '../../pages/RecoveryPage'
import { formatAge } from '../../utils/format'
import { InvitationsProvider } from '../invitations/useInvitations'
import { MarketsProvider } from '../markets/useMarkets'
import { RecoveryProvider } from '../recovery/useRecovery'
import { AppNav } from './AppNav'
import { NeedsAttention, OperatorProvider } from './attention'
import { StatusProvider, useClusterStatus } from './clusterStatus'

export function AppShell({
  account,
  onSignOut,
  notice,
}: {
  account?: string
  onSignOut?: () => Promise<void>
  notice?: string
}) {
  return (
    <OperatorProvider>
      <StatusProvider>
        <MarketsProvider>
          <RecoveryProvider>
            <InvitationsProvider account={account}>
              <ShellFrame
                account={account}
                onSignOut={onSignOut}
                notice={notice}
              />
            </InvitationsProvider>
          </RecoveryProvider>
        </MarketsProvider>
      </StatusProvider>
    </OperatorProvider>
  )
}

function ShellFrame({
  account,
  onSignOut,
  notice,
}: {
  account?: string
  onSignOut?: () => Promise<void>
  notice?: string
}) {
  const { status, connection, sampleAge } = useClusterStatus()
  const sample = status?.sample
  const stale = status !== undefined && sampleAge >= status.stale_after_ms
  let freshness = 'Current sample'
  if (connection === 'offline')
    freshness = stale ? 'Disconnected · stale' : 'Disconnected'
  else if (stale) freshness = 'Stale'
  else if (connection === 'starting') freshness = 'Waiting for sample'

  return (
    <main className="mx-auto max-w-312 p-[clamp(1rem,4.5vw,3.75rem)] pb-16">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line pb-6">
        <div>
          <h1 className="text-[clamp(1.75rem,4vw,2.25rem)] leading-[1.2] font-bold tracking-[-0.04em]">
            Lightfin Admin
          </h1>
          <p className="mt-1 text-sm text-muted">
            Cluster health, markets, recovery, and operator accounts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-muted">
          {sample && (
            <span>
              {sampleAge < 1000
                ? 'Collected just now'
                : `Collected ${formatAge(sampleAge)} ago`}
            </span>
          )}
          <Badge
            label={freshness}
            tone={
              connection === 'offline' || stale
                ? 'warn'
                : sample
                  ? 'good'
                  : 'muted'
            }
          />
          {account && <span className="text-sm text-ink">{account}</span>}
          {onSignOut && (
            <Button size="md" onClick={() => void onSignOut()}>
              Sign out
            </Button>
          )}
        </div>
      </header>
      {notice && (
        <p role="alert" className="mt-4 text-warning">
          {notice}
        </p>
      )}
      <AppNav />
      <NeedsAttention />
      <Switch>
        <Route path="/">
          <ClusterPage />
        </Route>
        <Route path="/markets">
          <MarketsPage />
        </Route>
        <Route path="/recovery">
          <RecoveryPage />
        </Route>
        <Route path="/invitations">
          <InvitationsPage />
        </Route>
        <Route>
          <Redirect href="/" />
        </Route>
      </Switch>
    </main>
  )
}
