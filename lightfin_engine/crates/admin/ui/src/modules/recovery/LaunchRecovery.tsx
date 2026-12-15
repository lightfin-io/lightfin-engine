import { Button } from '../../components/Button'
import { Select } from '../../components/Select'
import { planHelp, planLabels } from './model'
import { useRecovery } from './useRecovery'

export function LaunchRecovery() {
  const {
    view,
    plan,
    setPlan,
    pending,
    disabled,
    quorumHeld,
    selectedKind,
    launch,
    unavailable,
  } = useRecovery()
  if (!view?.can_launch) return null
  return (
    <form onSubmit={launch} className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm text-muted">
        Recovery plan
        <Select
          value={plan}
          onChange={event => setPlan(event.target.value)}
          disabled={disabled || !!pending}
          required
        >
          <option value="">Select a plan</option>
          {view.plans.map(({ name, kind }) => (
            <option key={name} value={name} disabled={unavailable(name, kind)}>
              {name} · {planLabels[kind]}
            </option>
          ))}
        </Select>
      </label>
      <Button
        type="submit"
        disabled={
          disabled || (!pending && (!plan || unavailable(plan, selectedKind)))
        }
      >
        {pending
          ? 'Retry launch'
          : selectedKind === 'pause_and_reconcile'
            ? 'Pause and reconcile'
            : 'Launch recovery'}
      </Button>
      {selectedKind && (
        <p className="basis-full text-sm text-muted">
          {planHelp[selectedKind]}
        </p>
      )}
      {selectedKind === 'pause_and_reconcile' && quorumHeld === false && (
        <p className="basis-full text-sm text-warning">
          Pause and reconcile needs a surviving quorum with a confirmed leader.
          Cluster status does not show one yet. Starting the plan still asks the
          venue adapter to close ingress.
        </p>
      )}
    </form>
  )
}
