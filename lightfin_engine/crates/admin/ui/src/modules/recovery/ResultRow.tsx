import type { Comparison } from './model'

export function ResultRow({
  label,
  counts,
}: {
  label: string
  counts: Comparison
}) {
  const problems = counts.changed + counts.missing + counts.unexpected
  return (
    <div>
      <dt className="inline font-medium text-ink">{label}</dt>{' '}
      <dd className="inline">
        <span>{counts.matched} matched</span>
        {' · '}
        <span className={counts.changed ? 'text-warning' : undefined}>
          {counts.changed} changed
        </span>
        {' · '}
        <span className={counts.missing ? 'text-warning' : undefined}>
          {counts.missing} missing
        </span>
        {' · '}
        <span className={counts.unexpected ? 'text-warning' : undefined}>
          {counts.unexpected} unexpected
        </span>
      </dd>
      {problems > 0 && (
        <p className="text-warning">
          {problems} {problems === 1 ? 'difference needs' : 'differences need'}{' '}
          review before this plan can reopen.
        </p>
      )}
    </div>
  )
}
