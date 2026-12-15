import type { SelectHTMLAttributes } from 'react'

export function Select({
  className = '',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`rounded-md border border-line bg-panel px-3 py-1.5 text-ink ${className}`}
      {...props}
    />
  )
}
