import { describe, expect, test } from 'bun:test'
import { isModOpenPath } from './modOpenPath'

describe('isModOpenPath', () => {
    test('accepts plain vault paths', () => {
        expect(isModOpenPath('notes/a.md')).toBe(true)
        expect(isModOpenPath('a.md')).toBe(true)
    })
    test('refuses sentinels, escapes and junk', () => {
        for (const p of [
            '::term:x',
            '::chat:',
            '::export:',
            '../x',
            'a/../x',
            '/etc/x',
            'a\\b',
            'a\0b',
            '.settings',
            '.daemon/crons/x.md',
            '.mods/other/main.js',
            'a/.git/config',
            './a.md',
            'a//b.md',
            '',
            3,
            null,
        ]) {
            expect(isModOpenPath(p)).toBe(false)
        }
    })
})
