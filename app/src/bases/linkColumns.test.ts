import { describe, expect, test } from 'bun:test'
import { isLinkColumn } from '../../../core/src/linkFix/columns'
import { LINKS_BASE_CONFIG } from '../../../core/src/linkFix/linksBaseConfig'

describe('isLinkColumn', () => {
    test('names a column bare or namespaced', () => {
        expect(isLinkColumn('fix', 'fix')).toBe(true)
        expect(isLinkColumn('note.fix', 'fix')).toBe(true)
        expect(isLinkColumn('note.reason', 'reason')).toBe(true)
        expect(isLinkColumn('reason', 'fix')).toBe(false)
        expect(isLinkColumn('note.link', 'fix')).toBe(false)
    })

    test('the base the app writes has a fix and a reason column', () => {
        expect(LINKS_BASE_CONFIG.order.some(c => isLinkColumn(c, 'fix'))).toBe(true)
        expect(LINKS_BASE_CONFIG.order.some(c => isLinkColumn(c, 'reason'))).toBe(true)
    })
})

describe('views compare links columns through isLinkColumn', () => {
    test('no view compares a column id with the bare word', async () => {
        const { readdirSync, readFileSync } = await import('node:fs')
        const bad: string[] = []
        for (const f of readdirSync(import.meta.dir)) {
            if (!/\.tsx?$/.test(f) || /\.(test|stories)\./.test(f)) continue
            const text = readFileSync(`${import.meta.dir}/${f}`, 'utf8')
            if (/[=!]==\s*'(fix|reason)'|'(fix|reason)'\s*[=!]==/.test(text)) bad.push(f)
        }
        expect(bad).toEqual([])
    })
})
