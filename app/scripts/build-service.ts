// Prebuild step: compile bismuth-service (app/src-tauri/service/main.swift), the helper that
// registers the daemon's launchd agent as Bismuth's own background item (SMAppService).
//
// Like bismuth-notify it is an externalBin, not a resource: only a binary in
// Bismuth.app/Contents/MacOS resolves Bundle.main to the app, and SMAppService reads the agent's
// plist (Contents/Library/LaunchAgents/com.bismuth.daemon.plist) from that bundle. Tauri resolves
// externalBins by a target-triple suffix and signs them with the app, so the output is
// `binaries/bismuth-service-<triple>` (gitignored).
//
// Off macOS there is nothing to compile (the daemon is a systemd unit there), but Tauri still
// requires every externalBin to exist, so a stub that exits 1 is written instead.
//
// Run: cd app && bun run scripts/build-service.ts   (or `bun run build:service`)
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertBuiltBinary, targetTriple } from './buildUtils'

const appDir = join(import.meta.dir, '..')
const source = join(appDir, 'src-tauri', 'service', 'main.swift')
// Embedded as the binary's __info_plist section: codesign takes the helper's identifier from it
// (the app's bundle id, as for bismuth-notify), and LSBackgroundOnly keeps a run from showing up
// on screen as the app.
const infoPlist = join(appDir, 'src-tauri', 'service', 'Info.plist')
const outDir = join(appDir, 'src-tauri', 'binaries')
const outFile = join(outDir, `bismuth-service-${targetTriple()}`)
mkdirSync(outDir, { recursive: true })

if (process.platform !== 'darwin') {
    writeFileSync(outFile, '#!/bin/sh\nexit 1\n')
    chmodSync(outFile, 0o755)
    console.log(`wrote service stub → ${outFile}`)
    process.exit(0)
}

console.log(`compiling service helper → ${outFile}`)
const build = spawnSync(
    'swiftc',
    [
        '-O',
        source,
        '-o',
        outFile,
        ...['-sectcreate', '__TEXT', '__info_plist', infoPlist].flatMap(a => [
            '-Xlinker',
            a,
        ]),
    ],
    { stdio: 'inherit' },
)
if (build.status !== 0) {
    console.error('swiftc failed (Xcode command line tools: xcode-select --install)')
    process.exit(1)
}
assertBuiltBinary(outFile, 'service', 10_000)
