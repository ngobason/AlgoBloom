import type { AuthService } from '../auth/use-session.ts'
import type { CodeSnapshot, EditorDraftStore } from './editor-draft.ts'
import { createSubmitPipeline } from './submit-pipeline.ts'
import type { SubmitState } from './submit-pipeline.ts'
import { createSubmissionTracker } from './submission-tracker.ts'
import type { SubmissionTrackingState } from './submission-tracker.ts'
import { createBigOAnalysis } from './big-o-analysis.ts'
import type { BigOAnalysisState } from './big-o-analysis.ts'
export type SubmissionTrackerFactory = (options: Pick<Parameters<typeof createSubmissionTracker>[0], 'auth' | 'draft'>) => ReturnType<typeof createSubmissionTracker>

export type SubmitPipelineFactory = (options: Pick<Parameters<typeof createSubmitPipeline>[0], 'auth' | 'draft'>) => ReturnType<typeof createSubmitPipeline>

interface WorkspaceSubmitState {
  readonly state: SubmitState
  readonly ready: boolean
  readonly uncertain?: CodeSnapshot
  readonly riskConfirmed: boolean
  readonly tracking?: SubmissionTrackingState
  readonly analysis?: BigOAnalysisState
  readonly analysisOpen?: boolean
}

/** Pure at construction. React connects resources after commit, so StrictMode
 * never leaks subscriptions from an abandoned render. Keep delivery uncertainty
 * across draft/problem changes within this Workspace and authentication context.
 */
export function createWorkspaceSubmitStore(options: { createTracker?: SubmissionTrackerFactory } = {}) {
  let snapshot: WorkspaceSubmitState = { state: { phase: 'idle' }, ready: false, riskConfirmed: false }
  const listeners = new Set<() => void>()
  let connection: { pipeline: ReturnType<typeof createSubmitPipeline>; tracker: ReturnType<typeof createSubmissionTracker>; analysis: ReturnType<typeof createBigOAnalysis>; draft: EditorDraftStore } | undefined
  let owner: { store: AuthService['store']; baseUrl: string; generation: number } | undefined
  function publish(next: WorkspaceSubmitState) { snapshot = next; for (const listener of listeners) listener() }
  function busy() { return ['validating', 'formatting', 'submitting'].includes(snapshot.state.phase) }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    connect(auth: AuthService, draft: EditorDraftStore, createPipeline: SubmitPipelineFactory = createSubmitPipeline) {
      const sameOwner = owner?.store === auth.store && owner.baseUrl === auth.baseUrl && owner.generation === auth.store.getGeneration()
      owner = { store: auth.store, baseUrl: auth.baseUrl, generation: auth.store.getGeneration() }
      const tracker = (options.createTracker ?? createSubmissionTracker)({ auth, draft })
      let selected = tracker.getSnapshot().submission
      const selectionListeners = new Set<() => void>()
      const analysis = createBigOAnalysis({ auth, draft, selection: {
        getSnapshot: () => selected,
        subscribe(listener) { selectionListeners.add(listener); return () => { selectionListeners.delete(listener) } },
      } })
      const entry = { pipeline: createPipeline({ auth, draft }), tracker, analysis, draft }
      connection = entry
      publish({ state: entry.pipeline.getSnapshot(), ready: true, uncertain: sameOwner ? snapshot.uncertain : undefined, riskConfirmed: false })
      const seen = new WeakSet<object>()
      const unsubscribeAnalysis = analysis.subscribe(() => {
        if (connection === entry) publish({ ...snapshot, analysis: analysis.getSnapshot(),
          analysisOpen: analysis.getSnapshot().phase === 'cancelled' ? false : snapshot.analysisOpen })
      })
      const unsubscribeTracker = entry.tracker.subscribe(() => {
        const next = tracker.getSnapshot().submission
        if (selected !== next) {
          selected = next
          if (selected) {
            selected.subtask_timings.forEach(Object.freeze)
            Object.freeze(selected.subtask_timings)
            Object.freeze(selected)
          }
          for (const listener of selectionListeners) listener()
        }
        if (connection === entry) publish({ ...snapshot, tracking: entry.tracker.getSnapshot() })
      })
      const unsubscribe = entry.pipeline.subscribe(() => {
        if (connection !== entry) return
        const state = entry.pipeline.getSnapshot()
        const sameSession = owner?.store === auth.store && owner.generation === auth.store.getGeneration()
        // Keep the first unresolved delivery. A later POST (including a valid
        // 202) cannot tell us whether that earlier request was accepted.
        const uncertain = sameSession ? snapshot.uncertain ?? (
          (state.phase === 'blocked' || state.phase === 'error') && state.outcomeUnknown ? state.snapshot : undefined
        ) : undefined
        publish({ ...snapshot, state, uncertain, tracking: sameSession ? snapshot.tracking : undefined,
          riskConfirmed: !sameSession || state.phase === 'idle' ? false : snapshot.riskConfirmed })
        if (connection === entry && sameSession && state.phase === 'accepted' && !seen.has(state.submission)) {
          seen.add(state.submission)
          entry.tracker.start({ accepted: state.submission, problemId: state.snapshot.problemId })
        }
      })
      return () => {
        // Dispose before unsubscribing: a cancelled in-flight POST may publish
        // outcomeUnknown, which must survive switching to another Problem.
        unsubscribeTracker()
        unsubscribeAnalysis()
        analysis.dispose()
        entry.tracker.dispose()
        try { entry.pipeline.dispose() } finally {
          unsubscribe()
          if (connection === entry) {
            connection = undefined
            publish({ ...snapshot, state: { phase: 'idle' }, tracking: undefined, analysis: undefined, analysisOpen: false, ready: false, riskConfirmed: false })
          }
        }
      }
    },
    confirmRisk(confirmed: boolean) { publish({ ...snapshot, riskConfirmed: confirmed }) },
    analyze() {
      const entry = connection
      if (!entry || snapshot.tracking?.phase !== 'completed' || snapshot.tracking.submission?.status === 'CE' || snapshot.analysis?.phase === 'loading') return
      publish({ ...snapshot, analysisOpen: true })
      return entry.analysis.analyze()
    },
    closeAnalysis() { connection?.analysis.cancel(); publish({ ...snapshot, analysisOpen: false }) },
    submit() {
      const entry = connection
      if (!entry || !snapshot.ready || busy() || snapshot.state.phase === 'accepted' || (snapshot.uncertain && !snapshot.riskConfirmed)) return
      // Consume only the acknowledgement, even if this attempt never POSTs.
      // The earlier delivery remains unresolved throughout validation/retries.
      if (snapshot.riskConfirmed) publish({ ...snapshot, riskConfirmed: false })
      entry.tracker.cancel()
      entry.analysis.cancel()
      publish({ ...snapshot, tracking: undefined })
      return entry.pipeline.submit(entry.draft.getSnapshot())
    },
  }
}

export type WorkspaceSubmitStore = ReturnType<typeof createWorkspaceSubmitStore>
