import type { InputHTMLAttributes } from 'react'

export function TextInput({
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`w-full rounded-md border border-line bg-canvas px-3 py-2 text-ink ${className}`}
      {...props}
    />
  )
}
