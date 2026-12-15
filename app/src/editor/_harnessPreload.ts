// app/src/editor/_harnessPreload.ts
//
// `bun test --preload` target of the editor harness's child run (Editor.harness.test.ts): the Solid
// runtime plugin is in place before any module loads, so no earlier import can have cached the
// server build of `solid-js`.
import { installSolidRuntime } from './_solidTestRuntime'

installSolidRuntime()
