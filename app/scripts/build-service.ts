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
//
// service/Info.plist gives the helper the app's bundle id, as for bismuth-notify, and
// LSBackgroundOnly keeps a run from showing up on screen as the app.
import { buildSwiftHelper } from './buildUtils'

buildSwiftHelper('service', 'bismuth-service', 'service')
