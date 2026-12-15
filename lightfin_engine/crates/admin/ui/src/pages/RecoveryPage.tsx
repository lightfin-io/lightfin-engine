import { useHashScroll } from '../hooks/useHashScroll'
import { LaunchRecovery } from '../modules/recovery/LaunchRecovery'
import { RecoveryJob } from '../modules/recovery/RecoveryJob'
import { useRecovery } from '../modules/recovery/useRecovery'

export function RecoveryPage() {
  const { view, present, offline, message } = useRecovery()
  useHashScroll(present)
  if (!view) return null
  return (
    <section
      id="recovery"
      className="mt-8 scroll-mt-8 space-y-4"
      aria-labelledby="recovery-title"
    >
      <h2 id="recovery-title" className="text-lg font-bold">
        Recovery
      </h2>
      <p className="text-sm text-muted">
        {view.can_launch
          ? 'Launch and reopening are approved separately. The person who starts a job cannot approve it.'
          : view.can_approve
            ? 'You can approve launch and ingress decisions. You cannot start a job.'
            : 'Job progress is visible here. Launch and approval follow the roles in admin.json.'}
      </p>
      {offline && (
        <p role="status" className="text-warning">
          Recovery status is disconnected.
        </p>
      )}
      {!view.available && (
        <p role="status" className="text-warning">
          Recovery job storage is unavailable.
        </p>
      )}
      <LaunchRecovery />
      {message && (
        <p role="status" className="text-sm text-warning">
          {message}
        </p>
      )}
      {view.jobs.length === 0 && (
        <p className="text-sm text-muted">No recovery jobs yet.</p>
      )}
      <ul className="space-y-3">
        {view.jobs.map(job => (
          <RecoveryJob key={job.id} job={job} />
        ))}
      </ul>
    </section>
  )
}
