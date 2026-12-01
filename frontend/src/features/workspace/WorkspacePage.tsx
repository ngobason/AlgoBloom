import AccountHeader from '../../app/AccountHeader.tsx'
import type { AuthService } from '../auth/use-session.ts'
import ProblemPanel from './ProblemPanel.tsx'
import { useProblem } from './use-problem.ts'
import { useState } from 'react'
import CodeEditor from './CodeEditor.tsx'
import type { EditorLoader } from './CodeEditor.tsx'
import { createEditorDraftStore } from './editor-draft.ts'
import SubmitPanel from './SubmitPanel.tsx'
import { createWorkspaceSubmitStore } from './workspace-submit-store.ts'
import type { SubmitPipelineFactory, WorkspaceSubmitStore } from './workspace-submit-store.ts'
import type { SubmissionTrackerFactory } from './workspace-submit-store.ts'
import SubmissionResultPanel from './SubmissionResultPanel.tsx'
import BigOAnalysisDrawer from './BigOAnalysisDrawer.tsx'

function WorkspaceEditor({ auth, problemId, loadEditor, submitStore, canSubmit, createPipeline }: {
  auth: AuthService; problemId: string; loadEditor?: EditorLoader; submitStore: WorkspaceSubmitStore;
  canSubmit: boolean; createPipeline?: SubmitPipelineFactory
}) {
  const [draft] = useState(() => createEditorDraftStore(problemId))
  return <div className="workspace-editor-column"><CodeEditor draft={draft} loadEditor={loadEditor} />
    <SubmitPanel auth={auth} draft={draft} store={submitStore} canSubmit={canSubmit} createPipeline={createPipeline} />
    <SubmissionResultPanel store={submitStore} problemId={problemId} />
    <BigOAnalysisDrawer store={submitStore} />
  </div>
}

export default function WorkspacePage({ auth, problemId, onLogout, editorLoader, submitPipelineFactory, submissionTrackerFactory }: {
  auth: AuthService; problemId: string; onLogout: () => void; editorLoader?: EditorLoader; submitPipelineFactory?: SubmitPipelineFactory; submissionTrackerFactory?: SubmissionTrackerFactory
}) {
  const problem = useProblem(auth, problemId)
  const [submitStore] = useState(() => createWorkspaceSubmitStore({ createTracker: submissionTrackerFactory }))
  return <main className="workspace-page">
    <AccountHeader role="STUDENT" workspace onLogout={onLogout} />
    <p className="eyebrow">KHÔNG GIAN HỌC TẬP · HỌC SINH</p>
    <h1>Code Workspace</h1>
    <div className="workspace-layout">
      <ProblemPanel data={problem.data} loading={problem.loading} message={problem.message} onReload={problem.reload} />
      <WorkspaceEditor key={`${auth.baseUrl}:${problemId}`} auth={auth} problemId={problemId} loadEditor={editorLoader}
        submitStore={submitStore} canSubmit={!!problem.data} createPipeline={submitPipelineFactory} />
    </div>
  </main>
}
