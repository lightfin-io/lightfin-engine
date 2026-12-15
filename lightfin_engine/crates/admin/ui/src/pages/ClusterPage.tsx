import { ClusterStatus } from '../modules/cluster/ClusterStatus'
import { RaftVoters } from '../modules/cluster/RaftVoters'
import { VenueProjections } from '../modules/cluster/VenueProjections'
import { useClusterStatus } from '../modules/shell/clusterStatus'

export function ClusterPage() {
  const { status, connection, sampleAge } = useClusterStatus()
  const sample = status?.sample
  const sampledNow = sample ? sample.sampled_at_ms + sampleAge : 0
  if (sample && status) {
    return (
      <>
        <ClusterStatus sample={sample} sampledNow={sampledNow} />
        <VenueProjections
          projections={sample.projections}
          sampledNow={sampledNow}
          staleAfter={status.stale_after_ms}
          commit={sample.committed_through}
        />
        <RaftVoters
          voters={sample.voters}
          leaderId={sample.leader_id}
          term={sample.term}
        />
      </>
    )
  }
  return (
    <section
      id="cluster"
      aria-labelledby="cluster-heading"
      className="mt-8 scroll-mt-8"
    >
      <h2 id="cluster-heading" className="mb-3 text-lg/normal font-[620]">
        Cluster status
      </h2>
      <p className="text-muted" role="status">
        {connection === 'offline'
          ? 'The status API is not responding. Market, recovery, and account controls keep retrying.'
          : 'The collector has not published a sample yet. Leader, quorum, and venue projections appear after the first pass.'}
      </p>
    </section>
  )
}
