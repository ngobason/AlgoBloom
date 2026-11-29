import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { createStudioApi } from './api.ts'
import { createGenerationTracker } from './generation.ts'

export function useGeneration(api: ReturnType<typeof createStudioApi>) {
  const tracker = useMemo(() => createGenerationTracker(api), [api])
  const state = useSyncExternalStore(tracker.subscribe, tracker.getSnapshot, tracker.getSnapshot)
  useEffect(() => () => tracker.dispose(), [tracker])
  return { state, tracker }
}
