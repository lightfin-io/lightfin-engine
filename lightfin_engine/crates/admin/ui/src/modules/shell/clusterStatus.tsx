import { createContext, useContext } from 'react'

import { useStatus } from '../../hooks/useStatus'

type ClusterStatus = ReturnType<typeof useStatus>

const StatusContext = createContext<ClusterStatus | null>(null)

export function StatusProvider({ children }: { children: React.ReactNode }) {
  const value = useStatus()
  return (
    <StatusContext.Provider value={value}>{children}</StatusContext.Provider>
  )
}

export function useClusterStatus() {
  const value = useContext(StatusContext)
  if (!value)
    throw new Error('useClusterStatus must be used inside StatusProvider')
  return value
}
