// Prebuild step: compile bismuth-notify (app/src-tauri/notifier/main.swift), the helper the daemon
// runs to post desktop notifications under Bismuth's name and icon.
//
// It is an externalBin, not a resource, because only a binary in Bismuth.app/Contents/MacOS gets
// the app's bundle identity — a resource in Contents/Resources posts as an unknown process. Tauri
// resolves externalBins by a target-triple suffix and signs them with the app, so the output is
// `binaries/bismuth-notify-<triple>` (gitignored, like bismuth-core).
//
// Off macOS there is nothing to compile (the daemon uses notify-send there), but Tauri still
// requires every externalBin to exist, so a stub that exits 1 is written instead.
//
// Run: cd app && bun run scripts/build-notifier.ts   (or `bun run build:notifier`)
//
// Keep the CFBundleIdentifier in notifier/Info.plist equal to tauri.conf.json's `identifier`:
// macOS refuses notifications from a helper whose signing identifier is not the app's bundle id
// (usernotificationsd: "requestAuthorization not allowed"). Without the embedded plist Tauri signs
// the helper as plain `bismuth-notify`.
import { buildSwiftHelper } from './buildUtils'

buildSwiftHelper('notifier', 'bismuth-notify', 'notifier')
