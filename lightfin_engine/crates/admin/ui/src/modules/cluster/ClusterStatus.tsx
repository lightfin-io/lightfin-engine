import type { Sample } from '../../status'
import { formatAge, formatCount } from '../../utils/format'

export function ClusterStatus({
  sample,
  sampledNow,
}: {
  sample: Sample
  sampledNow: number
}) {
  const total = sample.voters.length
  const ready = sample.voters.filter(voter => voter.health === 'ready').length
  const unreachable = sample.voters.filter(
    voter => voter.health === 'unreachable',
  ).length
  const poisoned = sample.voters.filter(
    voter => voter.health === 'poisoned',
  ).length
  const majority = Math.floor(total / 2) + 1
  const held = sample.leader_id !== null
  const counts = [
    `${ready} of ${total} ready`,
    `majority ${majority}`,
    unreachable > 0 ? `${unreachable} unreachable` : '',
    poisoned > 0 ? `${poisoned} poisoned` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <section
      id="cluster"
      aria-labelledby="cluster-heading"
      className="mt-8 scroll-mt-8"
    >
      <h2 id="cluster-heading" className="mb-1 text-lg/normal font-[620]">
        Cluster status
      </h2>
      <p className="mb-3 max-w-3xl text-sm text-muted">
        {held
          ? `Voter ${sample.leader_id} is the confirmed leader. A majority reported that leader in term ${formatCount(sample.term)}. ${ready} of ${total} voters are ready, so this quorum can serve.`
          : `No leader is confirmed. A ready voter must be serving, and more than half of the ${total} voters must report that same leader in the highest term. ${ready} are ready now. Pause and reconcile needs a confirmed leader.`}
      </p>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
        <SummaryMetric
          label="Quorum"
          value={held ? 'Held' : 'Not confirmed'}
          note={counts}
          tone={held ? 'good' : 'warn'}
        />
        <SummaryMetric
          label="Leader"
          value={held ? `Voter ${sample.leader_id}` : 'Unconfirmed'}
          tone={held ? 'good' : 'warn'}
        />
        <SummaryMetric
          label="Raft term"
          value={formatCount(sample.term)}
          numeric
        />
        <SummaryMetric
          label="Observed committed WAL"
          value={formatCount(sample.committed_through)}
          numeric
        />
        <SummaryMetric
          label="Latest checkpoint"
          value={formatCount(sample.checkpoint?.sequence ?? null)}
          numeric
          note={
            sample.checkpoint
              ? `Published ${formatAge(sampledNow - sample.checkpoint.published_at_ms)} ago`
              : 'No checkpoint published yet'
          }
        />
      </dl>
    </section>
  )
}

function SummaryMetric({
  label,
  value,
  numeric = false,
  note,
  tone,
}: {
  label: string
  value: string
  numeric?: boolean
  note?: string
  tone?: 'good' | 'warn'
}) {
  return (
    <div className="rounded-[0.6rem] border border-line bg-panel px-[1.125rem] py-4">
      <dt className="text-sm/normal text-muted">{label}</dt>
      <dd
        className={`mt-2 text-[clamp(1.125rem,2vw,1.5rem)] leading-tight wrap-anywhere ${numeric ? 'font-mono tabular-nums' : ''} ${tone === 'good' ? 'text-positive' : ''} ${tone === 'warn' ? 'text-warning' : ''}`}
      >
        {value}
      </dd>
      {note && <dd className="mt-2.5 text-sm/tight text-muted">{note}</dd>}
    </div>
  )
}
