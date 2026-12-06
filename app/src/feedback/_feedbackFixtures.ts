// app/src/feedback/_feedbackFixtures.ts — story fixtures for the feedback page: an interview
// transcript that ends in a finished ```feedback draft, and the device's saved errors a report can
// attach.
import type { TurnItem } from '../chat/chatTranscriptLogic'
import type { FeedbackError } from '../../../core/src/feedbackContract'
import { INTERVIEW_KICKOFF } from './feedbackLogic'

const say = (text: string): TurnItem => ({
    role: 'assistant',
    parts: [{ kind: 'text', text }],
    footer: null,
})

export const INTERVIEW_ITEMS: TurnItem[] = [
    { role: 'user', text: INTERVIEW_KICKOFF },
    say('Happy to. What do you mostly use Bismuth for?'),
    { role: 'user', text: 'Reading notes and a kanban for side projects.' },
    say('What gets in your way most often?'),
    { role: 'user', text: 'The graph is slow to pan in a big vault, and I miss a due-date column on kanban cards.' },
]

export const INTERVIEW_DONE_ITEMS: TurnItem[] = [
    ...INTERVIEW_ITEMS,
    say(
        'Thanks — here is a draft. Edit it below before you send it.\n\n```feedback\ntitle: Graph panning + kanban due dates\n\nI use Bismuth for reading notes and a kanban for side projects.\n\n- The graph is slow to pan in a big vault.\n- Kanban cards should be able to show a due-date column.\n```',
    ),
]

/** Saved errors as GET /feedback/errors returns them, newest first: one per kind, with and without
 *  a stack, one from before builds were stamped. */
export const SAVED_ERRORS: FeedbackError[] = [
    {
        ts: '2026-12-05T16:42:10.118Z',
        kind: 'caught',
        message: 'Failed to load PDF: InvalidPDFException: Invalid PDF structure.',
        where: 'preview: pdf',
        stack: 'InvalidPDFException: Invalid PDF structure.\n    at PDFDocumentProxy.open (pdf.mjs:1204:17)\n    at loadPreview (PdfPreview.tsx:88:23)',
        build: { version: '0.1.0', sha: '63d24c5b22fd', builtAt: '2026-12-05T09:12:44Z' },
    },
    {
        ts: '2026-12-05T11:03:55.902Z',
        kind: 'server',
        message: "ENOENT: no such file or directory, open 'projects/old plan.md'",
        where: 'POST /file',
        build: { version: '0.1.0', sha: '63d24c5b22fd', builtAt: '2026-12-05T09:12:44Z' },
    },
    {
        ts: '2026-12-02T20:17:31.400Z',
        kind: 'rejection',
        message: "TypeError: Cannot read properties of undefined (reading 'rows')",
        source: 'KanbanLayout.tsx:214:31',
        stack: "TypeError: Cannot read properties of undefined (reading 'rows')\n    at groupCards (KanbanLayout.tsx:214:31)\n    at runComputation (solid.js:812:22)",
        build: { version: '0.1.0', sha: '4eb7bf6fa911', builtAt: '2026-12-01T18:40:02Z' },
    },
    {
        ts: '2026-11-28T08:55:12.006Z',
        kind: 'error',
        message: 'ResizeObserver loop completed with undelivered notifications.',
    },
]
