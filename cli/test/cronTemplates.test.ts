// The `bismuth` commands and flags the ready-made daemon crons (core/src/cronTemplates.ts) tell
// the daemon to run must exist. This sits in cli/test because only the CLI workspace can load the
// command registry.
import { test, expect } from 'bun:test'
import { CRON_TEMPLATES } from '../../core/src/cronTemplates'
import { registry, resolveCommand } from '../src/registry'

test('every bismuth command a template body names exists', () => {
    for (const t of CRON_TEMPLATES) {
        const named = [...t.body.matchAll(/bismuth ([a-z][a-z-]*(?: [a-z][a-z-]*){0,2})/g)].map(
            m => m[1]!,
        )
        expect(named.length, t.id).toBeGreaterThan(0)
        for (const phrase of named) {
            const key = resolveCommand(phrase.split(' '))
            expect(key, `${t.id}: "bismuth ${phrase}"`).not.toBeNull()
        }
    }
})

test('every flag a template passes to page create is one it accepts', () => {
    const allowed = Object.keys(registry['page create']!.args!.flags!)
    for (const t of CRON_TEMPLATES)
        for (const [line] of t.body.matchAll(/bismuth page create [^\n]*/g))
            for (const f of line.matchAll(/ --([a-z-]+)/g)) expect(allowed).toContain(f[1]!)
})
