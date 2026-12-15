import type { ButtonHTMLAttributes } from 'react'

const sizes = {
  sm: 'px-3 py-1.5',
  md: 'px-3 py-2',
}

export function Button({
  className = '',
  size = 'sm',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { size?: keyof typeof sizes }) {
  return (
    <button
      type={type}
      className={`rounded-md border border-line bg-panel-heading text-sm font-medium hover:border-muted disabled:opacity-45 ${sizes[size]} ${className}`}
      {...props}
    />
  )
}
