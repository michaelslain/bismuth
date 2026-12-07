import { describe, expect, test } from 'bun:test'
import { routeTab } from './tabRouter'

describe('routeTab', () => {
    test('ignores anything that is not a plain tab', () => {
        expect(
            routeTab({ plainTab: false, inScope: false, inHome: false }),
        ).toBe('ignore')
        expect(
            routeTab({ plainTab: false, inScope: false, inHome: true }),
        ).toBe('ignore')
    })
    test('ignores a tab inside a tab scope', () => {
        expect(
            routeTab({ plainTab: true, inScope: true, inHome: false }),
        ).toBe('ignore')
        expect(
            routeTab({ plainTab: true, inScope: true, inHome: true }),
        ).toBe('ignore')
    })
    test('stays when focus is already in the pane home', () => {
        expect(
            routeTab({ plainTab: true, inScope: false, inHome: true }),
        ).toBe('stay')
    })
    test('goes home from anywhere else', () => {
        expect(
            routeTab({ plainTab: true, inScope: false, inHome: false }),
        ).toBe('home')
    })
    test('goes to the open dialog when focus is outside every scope', () => {
        expect(
            routeTab({
                plainTab: true,
                inScope: false,
                inHome: false,
                dialogOpen: true,
            }),
        ).toBe('scope')
        expect(
            routeTab({
                plainTab: true,
                inScope: false,
                inHome: true,
                dialogOpen: true,
            }),
        ).toBe('scope')
    })
    test('a dialog never reroutes a tab inside a scope or a non-tab key', () => {
        expect(
            routeTab({
                plainTab: true,
                inScope: true,
                inHome: false,
                dialogOpen: true,
            }),
        ).toBe('ignore')
        expect(
            routeTab({
                plainTab: false,
                inScope: false,
                inHome: false,
                dialogOpen: true,
            }),
        ).toBe('ignore')
    })
})
