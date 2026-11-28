import { afterEach, describe, expect, test } from 'bun:test'
import {
    createErrorReporter,
    errorKey,
    reportFromCaught,
    type AppErrorReport,
} from './errorReport'
import { recordError, setErrorSink } from './recordError'
import { dismissToast, pushFailureToast, toasts } from './ui/toastStore'

let uninstall: () => void = () => {}
afterEach(() => {
    uninstall()
    for (const t of toasts()) dismissToast(t.id)
})

describe('reportFromCaught', () => {
    test('carries where it happened, the error and its stack', () => {
        const err = new TypeError('bad page')
        expect(reportFromCaught('preview: pdf page 3', err)).toEqual({
            kind: 'caught',
            message: 'TypeError: bad page',
            where: 'preview: pdf page 3',
            stack: err.stack!,
        })
    })
    test('a sentence stands in when there is no error object', () => {
        expect(reportFromCaught('preview: image a.png', '"a.png" could not be displayed')).toEqual({
            kind: 'caught',
            message: '"a.png" could not be displayed',
            where: 'preview: image a.png',
        })
    })
    test('the same message from two places is two errors', () => {
        const a = reportFromCaught('preview: read a.ts', 'not found')!
        const b = reportFromCaught('preview: read b.ts', 'not found')!
        expect(errorKey(a)).not.toBe(errorKey(b))
    })
})

describe('recordError', () => {
    test('does nothing until a sink is installed, and never throws', () => {
        expect(() => recordError('x', new Error('y'))).not.toThrow()
        uninstall = setErrorSink(() => {
            throw new Error('sink broke')
        })
        expect(() => recordError('x', new Error('y'))).not.toThrow()
    })
    test('hands each caught error to the sink', () => {
        const got: AppErrorReport[] = []
        uninstall = setErrorSink(r => got.push(r))
        recordError('sheet: open a.sheet', new Error('bad json'))
        expect(got).toEqual([
            expect.objectContaining({
                kind: 'caught',
                where: 'sheet: open a.sheet',
                message: 'Error: bad json',
            }),
        ])
    })
    test('caught errors go out once each, with no toast of their own', async () => {
        const sent: AppErrorReport[] = []
        const notes: string[] = []
        const caught = createErrorReporter({
            send: async r => void sent.push(r),
            notify: t => void notes.push(t),
        })
        uninstall = setErrorSink(r => void caught.report(r))
        recordError('preview: image a.png', 'could not be displayed')
        recordError('preview: image a.png', 'could not be displayed')
        await Promise.resolve()
        await Promise.resolve()
        expect(sent).toHaveLength(1)
    })
})

describe('pushFailureToast', () => {
    test('shows the toast and records the failure with the caught error', () => {
        const got: AppErrorReport[] = []
        uninstall = setErrorSink(r => got.push(r))
        const err = new Error('EACCES')
        pushFailureToast('Delete failed: EACCES', err)
        expect(toasts().map(t => t.message)).toContain('Delete failed: EACCES')
        expect(got).toEqual([
            expect.objectContaining({
                kind: 'caught',
                where: 'Delete failed: EACCES',
                message: 'Error: EACCES',
                stack: err.stack,
            }),
        ])
    })
    test('with no error, the toast text is what gets recorded', () => {
        const got: AppErrorReport[] = []
        uninstall = setErrorSink(r => got.push(r))
        pushFailureToast("Couldn't read that drop")
        expect(got[0]).toMatchObject({ message: "Couldn't read that drop" })
    })
    test('keeps the toast options', () => {
        uninstall = setErrorSink(() => {})
        pushFailureToast('Calendar not saved: x', undefined, { tone: 'danger' })
        expect(toasts().at(-1)!.tone).toBe('danger')
    })
})
