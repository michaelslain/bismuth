import { test, expect } from 'bun:test'
import {
    feedbackEndpoint,
    submitFeedback,
    validateFeedback,
    FEEDBACK_LIMITS,
} from '../src/feedback'
import { FEEDBACK_ERROR_LIMITS } from '../src/feedbackContract'
import { ERROR_LIMITS, validatePayload } from '../../services/feedback/payload'

const good = { kind: 'written', title: ' Graph is slow ', body: ' panning stutters ' }

test('validate trims and fills build meta', () => {
    const r = validateFeedback(good)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.title).toBe('Graph is slow')
    expect(r.value.body).toBe('panning stutters')
    expect(r.value.meta?.platform).toBeTruthy()
    expect(r.value.meta?.appVersion).toBeTruthy()
    expect('contact' in r.value).toBe(false)
})

test('validate keeps caller meta and drops unknown keys', () => {
    const r = validateFeedback({
        ...good,
        kind: 'interview',
        contact: 'me@example.com',
        meta: { daemonName: 'ash', extra: 'x' },
        secret: 'nope',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.meta?.daemonName).toBe('ash')
    expect(r.value.contact).toBe('me@example.com')
    expect(JSON.stringify(r.value)).not.toContain('nope')
})

test('validate rejects bad input', () => {
    expect(validateFeedback(null).ok).toBe(false)
    expect(validateFeedback({ ...good, kind: 'rant' }).ok).toBe(false)
    expect(validateFeedback({ ...good, title: '   ' }).ok).toBe(false)
    expect(validateFeedback({ ...good, body: '' }).ok).toBe(false)
    expect(
        validateFeedback({ ...good, body: 'x'.repeat(FEEDBACK_LIMITS.body + 1) }).ok,
    ).toBe(false)
    expect(
        validateFeedback({ ...good, contact: 'x'.repeat(FEEDBACK_LIMITS.contact + 1) }).ok,
    ).toBe(false)
})

test('endpoint comes from BISMUTH_FEEDBACK_URL when set', () => {
    expect(feedbackEndpoint({ BISMUTH_FEEDBACK_URL: ' http://x/feedback ' })).toBe(
        'http://x/feedback',
    )
})

test('submit refuses invalid input without calling out', async () => {
    let called = false
    const r = await submitFeedback(
        { kind: 'written' },
        { endpoint: 'http://x', fetchImpl: (async () => ((called = true), new Response())) as any },
    )
    expect(r).toMatchObject({ ok: false, status: 400 })
    expect(called).toBe(false)
})

test('submit with no endpoint is 503', async () => {
    const r = await submitFeedback(good, { endpoint: '' })
    expect(r).toMatchObject({ ok: false, status: 503 })
})

test('submit posts the validated payload and returns the id', async () => {
    let sent: any
    const fetchImpl = (async (url: string, init: RequestInit) => {
        sent = { url, body: JSON.parse(String(init.body)) }
        return Response.json({ ok: true, id: 'abc' })
    }) as any
    const r = await submitFeedback(good, { endpoint: 'http://relay/feedback', fetchImpl })
    expect(r).toEqual({ ok: true, id: 'abc' })
    expect(sent.url).toBe('http://relay/feedback')
    expect(sent.body.title).toBe('Graph is slow')
})

test('submit maps relay failures', async () => {
    const answer = (status: number, body: object) =>
        (async () => Response.json(body, { status })) as any
    expect(
        await submitFeedback(good, { endpoint: 'http://r', fetchImpl: answer(429, { error: 'slow down' }) }),
    ).toEqual({ ok: false, error: 'slow down', status: 429 })
    expect(
        await submitFeedback(good, { endpoint: 'http://r', fetchImpl: answer(500, {}) }),
    ).toMatchObject({ ok: false, status: 502 })
    const boom = (async () => {
        throw new Error('ECONNREFUSED')
    }) as any
    const r = await submitFeedback(good, { endpoint: 'http://r', fetchImpl: boom })
    expect(r).toMatchObject({ ok: false, status: 502 })
    if (!r.ok) expect(r.error).toContain('ECONNREFUSED')
})

const savedError = {
    ts: '2026-12-05T16:42:10.118Z',
    kind: 'caught' as const,
    message: 'Failed to load PDF',
    where: 'preview: pdf',
    stack: 'at open (pdf.mjs:1:1)',
    build: { version: '0.1.0', sha: '63d24c5b22fd', builtAt: '2026-12-05T09:12:44Z' },
}

test('the app version is the build stamp: version and commit', () => {
    const r = validateFeedback(good)
    expect(r.ok && r.value.meta?.appVersion).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{12}$/)
})

test('attached errors are kept, and the relay accepts what core accepts', () => {
    const r = validateFeedback({ ...good, errors: [savedError, { ...savedError, extra: 1 }] })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.errors).toEqual([savedError, savedError])
    expect(validatePayload(r.value).ok).toBe(true)
    const plain = validateFeedback(good)
    expect(plain.ok && 'errors' in plain.value).toBe(false)
})

test('attached errors over the limits are refused by core and the relay alike', () => {
    const L = FEEDBACK_ERROR_LIMITS
    const bad = [
        'x',
        Array.from({ length: L.count + 1 }, () => savedError),
        [{ ...savedError, kind: 'warn' }],
        [{ ...savedError, message: ' ' }],
        [{ ...savedError, message: 'm'.repeat(L.message + 1) }],
        [{ ...savedError, stack: 's'.repeat(L.stack + 1) }],
        [{ ...savedError, build: { sha: 'abc' } }],
        [{ ...savedError, build: { version: '0.1.0', sha: 'a'.repeat(L.field + 1) } }],
    ]
    for (const errors of bad) {
        expect(validateFeedback({ ...good, errors }).ok).toBe(false)
        expect(validatePayload({ kind: 'written', title: 't', body: 'b', errors }).ok).toBe(false)
    }
})

test('the relay keeps its error limits in step with core', () => {
    expect(ERROR_LIMITS).toEqual(FEEDBACK_ERROR_LIMITS)
})

test('a full report with ten errors fits under the relay request cap', async () => {
    const { MAX_BODY_BYTES } = await import('../../services/feedback/server')
    const L = FEEDBACK_ERROR_LIMITS
    const big = {
        ts: '2026-12-05T16:42:10.118Z',
        kind: 'error',
        message: 'm'.repeat(L.message),
        stack: 's'.repeat(L.stack),
        source: 'o'.repeat(L.source),
        where: 'w'.repeat(L.where),
        build: { version: 'v'.repeat(L.field), sha: 'a'.repeat(L.field), builtAt: 'b'.repeat(L.field) },
    }
    const r = validateFeedback({
        ...good,
        title: 't'.repeat(FEEDBACK_LIMITS.title),
        body: 'b'.repeat(FEEDBACK_LIMITS.body),
        contact: 'c'.repeat(FEEDBACK_LIMITS.contact),
        errors: Array.from({ length: L.count }, () => big),
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(new TextEncoder().encode(JSON.stringify(r.value)).byteLength).toBeLessThan(MAX_BODY_BYTES)
})
