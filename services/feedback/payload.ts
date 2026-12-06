// The wire contract for POST /feedback + its pure validator and email formatter.

export type FeedbackPayload = {
    kind: 'written' | 'interview'
    title: string
    body: string
    contact?: string
    meta?: { appVersion?: string; platform?: string; daemonName?: string }
    /** The device's newest saved errors, attached only when the person ticked them on. */
    errors?: FeedbackError[]
}

/** One saved error as the app attaches it. Mirrors core/src/feedbackContract.ts. */
export type FeedbackError = {
    ts: string
    kind: 'error' | 'rejection' | 'caught' | 'server'
    message: string
    stack?: string
    source?: string
    where?: string
    build?: { version: string; sha?: string; builtAt?: string }
}

/** Mirrors FEEDBACK_ERROR_LIMITS in core/src/feedbackContract.ts; keep the two in step. */
export const ERROR_LIMITS = {
    count: 10,
    message: 1000,
    stack: 2000,
    source: 300,
    where: 200,
    field: 100,
} as const

const ERROR_KINDS = ['error', 'rejection', 'caught', 'server']

export type ValidateResult = { ok: true; value: FeedbackPayload } | { ok: false; error: string }

const META_KEYS = ['appVersion', 'platform', 'daemonName'] as const

const isObject = (x: unknown): x is Record<string, unknown> =>
    typeof x === 'object' && x !== null && !Array.isArray(x)

/** Validates untrusted JSON into a FeedbackPayload; unknown keys are dropped. */
export function validatePayload(x: unknown): ValidateResult {
    if (!isObject(x)) return { ok: false, error: 'body must be a JSON object' }
    if (x.kind !== 'written' && x.kind !== 'interview') {
        return { ok: false, error: "kind must be 'written' or 'interview'" }
    }
    if (typeof x.title !== 'string') return { ok: false, error: 'title must be a string' }
    const title = x.title.trim()
    if (title.length < 1 || title.length > 200) {
        return { ok: false, error: 'title must be 1 to 200 characters' }
    }
    if (typeof x.body !== 'string') return { ok: false, error: 'body must be a string' }
    const body = x.body.trim()
    if (body.length < 1 || body.length > 20000) {
        return { ok: false, error: 'body must be 1 to 20000 characters' }
    }
    const value: FeedbackPayload = { kind: x.kind, title, body }
    if (x.contact !== undefined) {
        if (typeof x.contact !== 'string') return { ok: false, error: 'contact must be a string' }
        const contact = x.contact.trim()
        if (contact.length > 200) return { ok: false, error: 'contact must be at most 200 characters' }
        if (contact) value.contact = contact
    }
    if (x.meta !== undefined) {
        if (!isObject(x.meta)) return { ok: false, error: 'meta must be an object' }
        const meta: NonNullable<FeedbackPayload['meta']> = {}
        for (const key of META_KEYS) {
            const v = x.meta[key]
            if (v === undefined) continue
            if (typeof v !== 'string') return { ok: false, error: `meta.${key} must be a string` }
            if (v.length > 100) return { ok: false, error: `meta.${key} must be at most 100 characters` }
            if (v) meta[key] = v
        }
        value.meta = meta
    }
    if (x.errors !== undefined) {
        const errors = validateErrors(x.errors)
        if (typeof errors === 'string') return { ok: false, error: errors }
        if (errors.length) value.errors = errors
    }
    return { ok: true, value }
}

/** The attached errors, or what is wrong with them. */
function validateErrors(x: unknown): FeedbackError[] | string {
    const L = ERROR_LIMITS
    if (!Array.isArray(x)) return 'errors must be an array'
    if (x.length > L.count) return `at most ${L.count} errors can be attached`
    const out: FeedbackError[] = []
    for (const [i, e] of x.entries()) {
        const at = `errors[${i}]`
        if (!isObject(e)) return `${at} must be an object`
        if (typeof e.ts !== 'string' || !e.ts || e.ts.length > L.field) return `${at}.ts must be a time`
        if (!ERROR_KINDS.includes(e.kind as string)) return `${at}.kind is not an error kind`
        if (typeof e.message !== 'string' || !e.message.trim() || e.message.length > L.message) {
            return `${at}.message must be 1 to ${L.message} characters`
        }
        const item: FeedbackError = { ts: e.ts, kind: e.kind as FeedbackError['kind'], message: e.message }
        for (const k of ['stack', 'source', 'where'] as const) {
            const v = e[k]
            if (v === undefined) continue
            if (typeof v !== 'string' || v.length > L[k]) return `${at}.${k} must be at most ${L[k]} characters`
            if (v) item[k] = v
        }
        if (e.build !== undefined) {
            const b = e.build
            if (!isObject(b) || typeof b.version !== 'string' || !b.version) return `${at}.build must name a version`
            const build: NonNullable<FeedbackError['build']> = { version: b.version }
            for (const k of ['version', 'sha', 'builtAt'] as const) {
                const v = b[k]
                if (v === undefined) continue
                if (typeof v !== 'string' || v.length > L.field) {
                    return `${at}.build.${k} must be at most ${L.field} characters`
                }
                if (v) build[k] = v
            }
            item.build = build
        }
        out.push(item)
    }
    return out
}

/** One attached error as plain text: a head line (time, kind, build), the message, where, the stack. */
export function formatError(e: FeedbackError): string {
    const build = e.build
        ? [e.build.version + (e.build.sha ? `+${e.build.sha}` : ''), e.build.builtAt ? `built ${e.build.builtAt}` : '']
              .filter(Boolean)
              .join(' ')
        : 'build unknown'
    const lines = [`${e.ts} // ${e.kind} // ${build}`, e.message]
    if (e.where) lines.push(`where: ${e.where}`)
    if (e.source) lines.push(`source: ${e.source}`)
    if (e.stack) lines.push(e.stack)
    return lines.join('\n')
}

const looksLikeEmail = (s: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s)

/** Subject + plain-text body (body, blank line, meta block) + reply-to when contact is an email. */
export function formatEmail(p: FeedbackPayload): { subject: string; text: string; replyTo?: string } {
    // header injection guard: subject is a single line
    const title = p.title.replace(/[\r\n]+/g, ' ')
    const lines = [`kind: ${p.kind}`]
    if (p.contact) lines.push(`contact: ${p.contact}`)
    if (p.meta?.appVersion) lines.push(`app version: ${p.meta.appVersion}`)
    if (p.meta?.platform) lines.push(`platform: ${p.meta.platform}`)
    if (p.meta?.daemonName) lines.push(`daemon name: ${p.meta.daemonName}`)
    const out: { subject: string; text: string; replyTo?: string } = {
        subject: `[bismuth feedback] ${p.kind} // ${title}`,
        text: `${p.body}\n\n${lines.join('\n')}\n${errorsSection(p.errors)}`,
    }
    if (p.contact && looksLikeEmail(p.contact)) out.replyTo = p.contact
    return out
}

function errorsSection(errors: FeedbackError[] | undefined): string {
    if (!errors?.length) return ''
    return `\nsaved errors (${errors.length}, newest first):\n\n${errors.map(formatError).join('\n\n')}\n`
}
