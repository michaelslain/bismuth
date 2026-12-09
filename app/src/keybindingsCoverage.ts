// app/src/keybindingsCoverage.ts
// Compile-time-only: proves Settings['keybindings'] (settings.ts) exposes exactly the ids in
// KEYBINDING_CATALOG (core/src/keybindings.ts) — no more, no fewer.
//
// This lives in its own plain .ts module, imported by settings.parity.test.ts, so the
// compile-time check sits beside the other settings-parity checks and is evaluated by `bun run typecheck`.
//
// NOTE: with Settings['keybindings'] declared as Record<KeybindingId, string>, this assertion is
// near-tautological — it now guards only against that declaration being loosened (e.g. to
// Record<string, string>). The id-set invariant itself is enforced at runtime by
// core/test/schema/settingsSchema.test.ts:190.
import type { Settings } from './settings'
import type { KeybindingId } from '../../core/src/keybindings'

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

export const keybindingsCoverCatalog: AssertEqual<
    keyof Settings['keybindings'],
    KeybindingId
> = true
