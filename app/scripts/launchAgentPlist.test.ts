// The daemon's launchd agent ships inside Bismuth.app (app/src-tauri/launchd/) and bismuth-service
// registers it by file name (daemon/src/lib/appAgent.ts). Every name that ties those together is
// pinned here, because a mismatch builds, bundles and signs cleanly, and only shows up on a user's
// machine as a daemon that never starts.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_ENV_VALUE, AGENT_PLIST } from '../../daemon/src/lib/appAgent'
import { LAUNCHD_LABEL } from '../../daemon/src/lib/config'
import { swiftcArgs } from './buildUtils'

const tauriDir = join(import.meta.dir, '..', 'src-tauri')
const read = (...p: string[]) => readFileSync(join(tauriDir, ...p), 'utf8')
const conf = JSON.parse(read('tauri.conf.json'))
const plist = read('launchd', AGENT_PLIST)
const key = (k: string) =>
    plist.match(new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`))?.[1]

test('the bundle carries the agent plist where SMAppService looks', () => {
    expect(conf.bundle.macOS.files[`Library/LaunchAgents/${AGENT_PLIST}`]).toBe(
        `launchd/${AGENT_PLIST}`,
    )
    const helper = read('service', 'main.swift')
    expect(helper).toContain(`"${AGENT_PLIST}"`)
    // The daemon's agent is registered on its own; SMAppService.mainApp (the app window at login)
    // is reached only through the explicit `app` target, for the app.openAtLogin setting.
    expect(helper).toContain('target == "app" ? SMAppService.mainApp : SMAppService.agent(')
    expect(conf.bundle.externalBin).toContain('binaries/bismuth-service')
})

test('the plist names the daemon the app ships, under the daemon label', () => {
    expect(key('Label')).toBe(LAUNCHD_LABEL)
    expect(conf.bundle.resources).toContain('resources/daemon')
    // Tauri stages bundle.resources under Contents/Resources/<path>.
    expect(key('BundleProgram')).toBe(
        'Contents/Resources/resources/daemon/bin/bismuth-daemon',
    )
    expect(key('BISMUTH_DAEMON_AGENT')).toBe(AGENT_ENV_VALUE)
    expect(plist).toMatch(
        new RegExp(
            `<key>AssociatedBundleIdentifiers</key>\\s*<array>\\s*<string>${conf.identifier.replace(/\./g, '\\.')}</string>`,
        ),
    )
})

test("the service helper's embedded bundle id is the app's identifier", () => {
    expect(read('service', 'Info.plist')).toContain(
        `<string>${conf.identifier}</string>`,
    )
    expect(read('..', 'scripts', 'build-service.ts')).toContain(
        "buildSwiftHelper('service', 'bismuth-service'",
    )
    expect(swiftcArgs('service', 'out').at(-1)).toBe(
        join(tauriDir, 'service', 'Info.plist'),
    )
})
