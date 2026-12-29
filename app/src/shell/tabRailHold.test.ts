// What may hold the unpinned rail open once the pointer has left: a rename in progress, nothing else.
// A pressed button keeps the focus, and the graph never takes it, so a plain `:focus-within` leaves the
// rail open over the graph until the next click. The story `PressedButtonLetsGo` shows it in a browser.
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const rules = (file: string) =>
    readFileSync(join(import.meta.dir, file), 'utf8').replace(
        /\/\*[\s\S]*?\*\//g,
        '',
    )

describe('what holds the tab rail open', () => {
    for (const file of ['TabRail.module.css', 'TabRailRow.module.css']) {
        it(`${file}: a focused field, never any focus`, () => {
            const css = rules(file)
            expect(css).toContain(':has(input:focus)')
            expect(css).not.toContain(':focus-within')
        })
    }
})
