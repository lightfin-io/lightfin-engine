import { type Phase, type PlanKind, tracks } from './model'

export function JobProgress({ kind, phase }: { kind: PlanKind; phase: Phase }) {
  const steps = tracks[kind]
  const current = steps.findIndex(step => step.phases.includes(phase))
  return (
    <ol aria-label="Job progress" className="flex flex-wrap gap-2 text-sm">
      {steps.map((step, index) => (
        <li
          key={step.label}
          aria-current={index === current ? 'step' : undefined}
          className={`rounded-full border px-2.5 py-1 ${
            index === current
              ? 'border-positive text-ink'
              : current > index
                ? 'border-line text-positive'
                : 'border-line text-muted'
          }`}
        >
          {index + 1}. {step.label}
        </li>
      ))}
    </ol>
  )
}
