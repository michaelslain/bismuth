// core/src/feedbackContract.ts — the feedback wire contract (types + limits) with no runtime
// imports, so the app (and its mobile bundle) can share it without pulling in node: modules.
// core/src/feedback.ts validates and sends against it; services/feedback/payload.ts carries its own
// copy for the separately deployed relay — keep the limits in step.
export type FeedbackKind = 'written' | 'interview'

export type FeedbackPayload = {
    kind: FeedbackKind
    title: string
    body: string
    /** An optional reply-to the user typed: an email or a handle. */
    contact?: string
    meta?: { appVersion?: string; platform?: string; daemonName?: string }
    /** The device's newest saved errors, attached only when the person ticked them on. */
    errors?: FeedbackError[]
}

/** One saved error as a report carries it: core/src/appErrors.ts's entry without its vault. */
export type FeedbackError = {
    ts: string
    kind: 'error' | 'rejection' | 'caught' | 'server'
    message: string
    stack?: string
    source?: string
    where?: string
    /** The build that hit it: the package version, its commit and when it was built. */
    build?: { version: string; sha?: string; builtAt?: string }
}

export const FEEDBACK_LIMITS = { title: 200, body: 20000, contact: 200, meta: 100 } as const

/** What an attached error may hold. The relay refuses a request over 64 KiB, and ten errors at
 *  these sizes stay under half of it beside a full body. */
export const FEEDBACK_ERROR_LIMITS = {
    count: 10,
    message: 1000,
    stack: 2000,
    source: 300,
    where: 200,
    field: 100,
} as const
