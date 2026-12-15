import { useEffect } from 'react'

export function scrollToHash(href = window.location.href) {
  const id = href.split('#')[1]
  if (!id) return
  const attempt = (left: number) => {
    const node = document.getElementById(id)
    if (node) {
      node.scrollIntoView()
      return
    }
    if (left > 0) window.setTimeout(() => attempt(left - 1), 50)
  }
  attempt(20)
}

export function useHashScroll(ready: boolean) {
  useEffect(() => {
    if (ready) scrollToHash()
  }, [ready])
}
