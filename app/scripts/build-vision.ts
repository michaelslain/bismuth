// Prebuild step: compile bismuth-vision (app/src-tauri/vision/main.swift), the helper core runs to
// read handwriting and scans on-device with Apple's Vision framework.
//
// Like bismuth-notify it is an externalBin: Tauri resolves it by a target-triple suffix, copies it
// into Bismuth.app/Contents/MacOS and signs it with the app, so the output is
// `binaries/bismuth-vision-<triple>` (gitignored).
//
// Off macOS there is nothing to compile, but Tauri still requires every externalBin to exist, so a
// stub that exits 1 is written instead.
//
// Run: cd app && bun run scripts/build-vision.ts   (or `bun run build:vision`)
//
// In Contents/MacOS macOS otherwise takes each run for the app and shows it on screen;
// vision/Info.plist marks the helper background-only before its first line.
import { buildSwiftHelper } from './buildUtils'

buildSwiftHelper('vision', 'bismuth-vision', 'vision helper')
