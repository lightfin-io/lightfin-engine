import { Badge } from '../../components/Badge'
import { StatusTable } from '../../components/StatusTable'
import type { Counter, Voter } from '../../status'
import { formatCount } from '../../utils/format'

export function RaftVoters({
  voters,
  leaderId,
  term,
}: {
  voters: Voter[]
  leaderId: Counter
  term: Counter
}) {
  return (
    <section aria-labelledby="voters-heading" className="mt-8">
      <h2 id="voters-heading" className="mb-1 text-lg/normal font-[620]">
        Raft voters
      </h2>
      <p className="mb-3 text-sm text-muted">
        A voter counts toward the leader decision when it is ready and on the
        current term. A different term means that voter has not caught the
        highest term in this sample.
      </p>
      <StatusTable
        headingId="voters-heading"
        columns={[
          'Voter',
          'Health',
          'Term alignment',
          'Raft term',
          'Committed WAL',
        ]}
      >
        {voters.map(voter => (
          <tr key={voter.id}>
            <th scope="row">
              Voter {voter.id}
              {voter.id === leaderId && (
                <span className="ml-2.5 text-sm/normal text-positive">
                  Leader
                </span>
              )}
            </th>
            <td>
              <Badge
                label={voter.health}
                tone={voter.health === 'ready' ? 'good' : 'warn'}
              />
            </td>
            <td
              className={
                alignment(voter, term) === 'Current term' ? '' : 'text-warning'
              }
            >
              {alignment(voter, term)}
            </td>
            <td className="font-mono tabular-nums">
              {formatCount(voter.term)}
            </td>
            <td className="font-mono tabular-nums">
              {formatCount(voter.committed_through)}
            </td>
          </tr>
        ))}
      </StatusTable>
    </section>
  )
}

function alignment(voter: Voter, term: Counter) {
  if (voter.term === null || term === null) return 'Unknown'
  return voter.term === term ? 'Current term' : 'Different term'
}
