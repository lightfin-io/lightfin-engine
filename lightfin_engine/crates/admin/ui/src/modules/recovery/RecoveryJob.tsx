import { ApprovalStatus, canApprove } from '../../components/ApprovalStatus'
import { Badge } from '../../components/Badge'
import { Button } from '../../components/Button'
import { formatCount } from '../../utils/format'
import { CommandReconciliation } from './CommandReconciliation'
import { JobProgress } from './JobProgress'
import { ResultRow } from './ResultRow'
import { type Job, nextStep, phases, planLabels } from './model'
import { useRecovery } from './useRecovery'

const warnPhases = new Set([
  'failed',
  'mismatch',
  'ingress_uncertain',
  'awaiting_launch_approval',
  'awaiting_approval',
  'reviewing_commands',
])

export function RecoveryJob({ job }: { job: Job }) {
  const { view, disabled, submit, refresh } = useRecovery()
  if (!view) return null
  return (
    <li
      id={`recovery-job-${job.id}`}
      className="scroll-mt-8 space-y-3 rounded-md border border-line bg-panel p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-medium">{job.plan}</h3>
          <p className="text-sm text-muted">{planLabels[job.kind]}</p>
          <p className="font-mono text-xs wrap-anywhere text-muted">
            Request {job.id}
          </p>
        </div>
        <Badge
          label={phases[job.phase]}
          tone={
            job.phase === 'complete'
              ? 'good'
              : warnPhases.has(job.phase)
                ? 'warn'
                : 'muted'
          }
        />
      </div>
      <JobProgress kind={job.kind} phase={job.phase} />
      {job.phase !== 'mismatch' && (
        <p className="text-sm text-muted">{nextStep(job)}</p>
      )}
      <div className="space-y-1 text-sm text-muted">
        <p>
          Requested by {job.requested.operator} ·{' '}
          {new Date(job.requested.at_ms).toLocaleString()}
        </p>
        <ApprovalStatus
          approval={job.launch_approval}
          label="Launch approvals"
          operator={view.operator}
        />
        {job.ingress_approval && (
          <ApprovalStatus
            approval={job.ingress_approval}
            label="Ingress approvals"
            operator={view.operator}
          />
        )}
        {job.wal_sequence !== null && (
          <p>Replayed through WAL {formatCount(job.wal_sequence)}</p>
        )}
        {job.reconciliation && (
          <dl className="grid gap-1">
            <div>
              <dt className="inline font-medium text-ink">
                {job.command_review
                  ? 'Initial recovery point'
                  : 'Recovery point'}
              </dt>{' '}
              <dd className="inline">
                expected WAL{' '}
                {formatCount(job.reconciliation.expected_wal_sequence)} ·{' '}
                {job.kind === 'pause_and_reconcile'
                  ? 'engine WAL'
                  : 'restored WAL'}{' '}
                {formatCount(job.reconciliation.restored_wal_sequence)}
              </dd>
            </div>
            <ResultRow
              label="Open orders"
              counts={job.reconciliation.open_orders}
            />
            <ResultRow
              label="Gateway watermarks"
              counts={job.reconciliation.gateway_watermarks}
            />
          </dl>
        )}
      </div>
      {job.reconciliation && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <a
            className="underline"
            href={`/api/recovery/jobs/${encodeURIComponent(job.id)}/reports/expected.tsv`}
          >
            Download venue report
          </a>
          <a
            className="underline"
            href={`/api/recovery/jobs/${encodeURIComponent(job.id)}/reports/actual.tsv`}
          >
            Download engine report
          </a>
        </div>
      )}
      {job.phase === 'mismatch' && (
        <p className="text-sm text-warning">
          Keep ingress closed. Compare the reports, reconcile the venue records,
          and launch the plan again.
        </p>
      )}
      {job.phase === 'awaiting_approval' && (
        <p className="text-sm text-muted">
          Verify the venue’s receipts, executions, and feed cursors before
          approving the reopening.
        </p>
      )}
      {job.problem && <p className="text-sm text-warning">{job.problem}</p>}
      <CommandReconciliation
        job={job}
        canAct={view.can_launch}
        disabled={disabled}
        refresh={refresh}
      />
      {view.can_approve &&
        job.phase === 'awaiting_launch_approval' &&
        canApprove(
          job.launch_approval,
          job.requested.operator,
          view.operator,
        ) && (
          <Button
            disabled={disabled}
            onClick={() =>
              void submit(
                `/api/recovery/jobs/${encodeURIComponent(job.id)}/approve-launch`,
                { approve: true },
              )
            }
          >
            Approve launch for {job.plan}
          </Button>
        )}
      {view.can_approve &&
        job.phase === 'awaiting_approval' &&
        job.ingress_approval &&
        canApprove(
          job.ingress_approval,
          job.requested.operator,
          view.operator,
        ) && (
          <Button
            disabled={disabled}
            onClick={() => {
              void submit(
                `/api/recovery/jobs/${encodeURIComponent(job.id)}/approve`,
                { reopen_ingress: true },
              )
            }}
          >
            Approve reopening ingress for {job.plan}
          </Button>
        )}
    </li>
  )
}
