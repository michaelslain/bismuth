// The TAB-STOP guard (tab-focus-order plan, Task 6). Chrome and content items are never Tab stops;
// only a TabScope's fields are, and the primitives get that from `useTabStop()`. So no production
// source writes a literal `tabindex` whose value is 0 (`tabindex={0}`, `tabindex="0"`,
// `tabIndex={0}`, or a ternary arm `? 0`). A literal 0 puts the element in the tab order
// everywhere, including the sidebar, tab rail and toolbars.
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(import.meta.dir, '..')

/** `path -> reason` for a file allowed to write a literal tab stop. Expected empty. */
const ALLOWED: Record<string, string> = {}

function productionFiles(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) return productionFiles(path)
        if (!name.endsWith('.ts') && !name.endsWith('.tsx')) return []
        if (/\.(stories|test)\.tsx?$/.test(name)) return []
        return [path]
    })
}

function stripComments(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '')
}

/** The value text of every `tabindex=` / `tabIndex=` attribute: a quoted string, or a `{…}` group
 *  read to its matching brace so a multi-line ternary is seen whole. */
export function tabindexValues(text: string): string[] {
    const out: string[] = []
    const re = /\btabindex\s*=\s*/gi
    for (let m = re.exec(text); m; m = re.exec(text)) {
        const at = m.index + m[0].length
        if (text[at] === '"' || text[at] === "'") {
            const end = text.indexOf(text[at], at + 1)
            out.push(text.slice(at + 1, end))
        } else if (text[at] === '{') {
            let depth = 0
            let i = at
            for (; i < text.length; i++) {
                if (text[i] === '{') depth++
                else if (text[i] === '}' && --depth === 0) break
            }
            out.push(text.slice(at + 1, i))
        }
    }
    return out
}

/** True when the value can evaluate to a bare literal 0 (not `-1`, `0.5`, `x0`, `tabStop()`). */
export function isLiteralStop(value: string): boolean {
    return /(^|[^\w.$-])0(?![\w.])/.test(value.trim())
}

describe('tab stops', () => {
    it('detects the literal forms', () => {
        expect(isLiteralStop('0')).toBe(true)
        expect(isLiteralStop('cardActive(row)\n ? 0\n : undefined')).toBe(true)
        expect(isLiteralStop('-1')).toBe(false)
        expect(isLiteralStop('props.tabindex ?? tabStop()')).toBe(false)
        expect(isLiteralStop('cond ? -1 : undefined')).toBe(false)
        expect(tabindexValues('<a tabIndex={0} tabindex="0" />')).toEqual(['0', '0'])
    })

    it('no production source writes a literal tabindex of 0', () => {
        const found: string[] = []
        for (const file of productionFiles(SRC)) {
            const rel = relative(SRC, file)
            if (rel in ALLOWED) continue
            const text = stripComments(readFileSync(file, 'utf8'))
            for (const v of tabindexValues(text)) if (isLiteralStop(v)) found.push(`${rel}: tabindex ${v.replace(/\s+/g, ' ')}`)
        }
        expect(found).toEqual([])
    })

    it('every allow-list entry names a reason and a file that still exists', () => {
        for (const [path, reason] of Object.entries(ALLOWED)) {
            expect(reason.length).toBeGreaterThan(10)
            expect(() => statSync(join(SRC, path))).not.toThrow()
        }
    })
})
