import { Badge } from '../../components/Badge'
import { StatusTable } from '../../components/StatusTable'
import type { Counter, Projection } from '../../status'
import { formatAge, formatCount } from '../../utils/format'

export function VenueProjections({
  projections,
  sampledNow,
  staleAfter,
  commit,
}: {
  projections: Projection[]
  sampledNow: number
  staleAfter: number
  commit: Counter
}) {
  return (
    <section aria-labelledby="projections-heading" className="mt-8">
      <h2 id="projections-heading" className="mb-1 text-lg/normal font-[620]">
        Venue projections
      </h2>
      <p className="mb-3 max-w-3xl text-sm text-muted">
        Lag is the newest observed commit minus the venue cursor. Expired means
        that cursor is behind the replay floor, so the venue can no longer
        resume from it.
      </p>
      {projections.length > 0 ? (
        <StatusTable
          headingId="projections-heading"
          columns={[
            'Projection',
            'WAL cursor',
            'WAL lag',
            'Replay floor',
            'Cursor status',
            'Report age',
          ]}
        >
          {projections.map(projection => (
            <ProjectionRow
              key={projection.name}
              projection={projection}
              sampledNow={sampledNow}
              staleAfter={staleAfter}
              commit={commit}
            />
          ))}
        </StatusTable>
      ) : (
        <p className="mt-4 text-muted">No projection sources configured.</p>
      )}
    </section>
  )
}

function ProjectionRow({
  projection,
  sampledNow,
  staleAfter,
  commit,
}: {
  projection: Projection
  sampledNow: number
  staleAfter: number
  commit: Counter
}) {
  const reportAge =
    projection.reported_at_ms === null
      ? null
      : sampledNow - projection.reported_at_ms
  const stale = reportAge !== null && reportAge >= staleAfter
  const ahead =
    projection.cursor !== null && commit !== null && projection.lag === null
  const expiryTone =
    projection.expiry === 'retained'
      ? 'good'
      : projection.expiry === 'expired'
        ? 'warn'
        : 'muted'
  return (
    <tr>
      <th scope="row">{projection.name}</th>
      <td className="font-mono tabular-nums">
        {formatCount(projection.cursor)}
      </td>
      <td className={ahead ? 'text-warning' : 'font-mono tabular-nums'}>
        {ahead ? 'Ahead of commit' : formatCount(projection.lag)}
      </td>
      <td className="font-mono tabular-nums">
        {formatCount(projection.replay_floor)}
      </td>
      <td>
        <Badge label={projection.expiry} tone={expiryTone} />
      </td>
      <td className={stale ? 'text-warning' : 'text-muted'}>
        {reportAge === null
          ? '—'
          : `${formatAge(reportAge)} ago${stale ? ' · Stale' : ''}`}
      </td>
    </tr>
  )
}
