// app/src/settings.persist.test.ts
import { describe, expect, it } from 'bun:test'
import { firstLaunchImport, DEFAULTS } from './settings'
import { stringify } from 'yaml'

describe('firstLaunchImport', () => {
    it('returns null when there is no legacy localStorage blob', () => {
        expect(firstLaunchImport(null, {})).toBeNull()
    })

    it('returns null when the server already has non-default settings', () => {
        const legacy = JSON.stringify({
            appearance: { uiFont: 'Monaspace Radon' },
        })
        // server differs from defaults -> user already migrated; don't clobber
        const serverData = { appearance: { uiFont: 'Monaspace Neon' } }
        expect(firstLaunchImport(legacy, serverData)).toBeNull()
    })

    it('returns the merged settings to seed when legacy exists and server is bare defaults', () => {
        const legacy = JSON.stringify({
            appearance: { uiFont: 'Monaspace Radon' },
        })
        // server == defaults (freshly initialized settings.yaml)
        const out = firstLaunchImport(legacy, structuredClone(DEFAULTS))
        expect(out).not.toBeNull()
        expect(out!.appearance.uiFont).toBe('Monaspace Radon')
    })

    it('round-trips through yaml.stringify without throwing', () => {
        const legacy = JSON.stringify({ graph: { graphLabelHubCount: 9 } })
        const out = firstLaunchImport(legacy, structuredClone(DEFAULTS))!
        expect(() => stringify(out)).not.toThrow()
    })
})
