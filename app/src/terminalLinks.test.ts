import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { terminalLinkHandler, terminalWebLinkActivate } from './terminalLinks'

function click() {
    let prevented = false
    const event = { preventDefault: () => (prevented = true) } as unknown as MouseEvent
    return { event, prevented: () => prevented }
}

describe('terminal links', () => {
    test('an OSC 8 hyperlink opens through the given opener, with no confirm prompt', () => {
        const opened: string[] = []
        const c = click()
        const realConfirm = globalThis.confirm
        let confirmed = 0
        globalThis.confirm = () => (confirmed++, true)
        try {
            terminalLinkHandler(u => opened.push(u)).activate(c.event, 'https://example.com/a', {
                start: { x: 1, y: 1 },
                end: { x: 10, y: 1 },
            })
        } finally {
            globalThis.confirm = realConfirm
        }
        expect(opened).toEqual(['https://example.com/a'])
        expect(confirmed).toBe(0)
        expect(c.prevented()).toBe(true)
    })

    test('a bare URL opens through the given opener', () => {
        const opened: string[] = []
        const c = click()
        terminalWebLinkActivate(u => opened.push(u))(c.event, 'https://example.com/b')
        expect(opened).toEqual(['https://example.com/b'])
        expect(c.prevented()).toBe(true)
    })

    test('the terminal wires both handlers to openExternalUrl', () => {
        const src = readFileSync(join(import.meta.dir, 'Terminal.tsx'), 'utf8')
        expect(src).toContain('linkHandler: terminalLinkHandler(openExternalUrl)')
        expect(src).toContain('new WebLinksAddon(terminalWebLinkActivate(openExternalUrl))')
    })
})
