import { describe, expect, test } from 'bun:test'
import { FRAME_SANDBOX, frameCsp, frameSrcdoc } from './frameDoc'

const bootUrl = 'http://localhost:1420/assets/frameBoot-abc.js'

describe('frame document', () => {
    test('sandbox is scripts only', () => {
        expect(FRAME_SANDBOX).toBe('allow-scripts')
        for (const flag of ['same-origin', 'forms', 'popups', 'top-navigation'])
            expect(FRAME_SANDBOX).not.toContain(flag)
    })

    test('csp without network', () => {
        expect(frameCsp({ bootUrl, network: false })).toBe(
            `default-src 'none'; script-src ${bootUrl}; style-src 'unsafe-inline'; img-src data:; font-src data:`,
        )
    })

    test('csp with network adds https images only', () => {
        expect(frameCsp({ bootUrl, network: true })).toBe(
            `default-src 'none'; script-src ${bootUrl}; style-src 'unsafe-inline'; img-src data: https:; font-src data:`,
        )
    })

    test('srcdoc carries the csp meta and exactly one script, the boot script', () => {
        const doc = frameSrcdoc({ bootUrl, network: false, key: 'k1' })
        expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="`)
        expect(doc.match(/<script/g)?.length).toBe(1)
        expect(doc).toContain(`src="${bootUrl}" data-key="k1"`)
    })
})
