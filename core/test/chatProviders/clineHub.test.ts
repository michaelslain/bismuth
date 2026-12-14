// Which cline versions keep their tools in the process Bismuth spawned, and the env that makes them.
import { describe, expect, test } from 'bun:test'
import { clineHubEnv, clineKeepsToolsLocal } from '../../src/chatProviders/acp/clineHub'
import { useTempHome } from '../support/tempHome'

useTempHome()

describe('clineKeepsToolsLocal', () => {
    test('takes the tested version and anything newer', () => {
        for (const v of ['3.0.76', '3.0.76\n', 'v3.0.77', 'cline 3.1.0', '4.0.0', '3.0.100'])
            expect(clineKeepsToolsLocal(v), v).toBe(true)
    })
    test('turns down an older version and anything unreadable', () => {
        for (const v of ['3.0.75', '2.99.99', '3.0.9', '', 'error', '3.0'])
            expect(clineKeepsToolsLocal(v), v).toBe(false)
    })
})

describe('clineHubEnv', () => {
    test('an open vault keeps the user\'s own hub setting', () => {
        expect(clineHubEnv({ kind: 'open' })).toEqual({})
    })
    test('a confined chat looks for the hub record inside the write-denied profile folder', () => {
        expect(clineHubEnv({ kind: 'wrapped', key: 'k', profilePath: '/v/.daemon/tmp/sandbox/a.sb' })).toEqual({
            CLINE_SESSION_BACKEND_MODE: 'local',
            CLINE_HUB_DISCOVERY_PATH: '/v/.daemon/tmp/sandbox/no-cline-hub.json',
        })
    })
})
