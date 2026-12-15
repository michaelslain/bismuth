// app/src/keybindings.ts
// Pure keyboard-shortcut matching: turn a settings.keybindings combo string into
// a predicate over a KeyboardEvent. The combo grammar and the action catalog
// live in core/src/keybindings.ts; this is just the runtime matcher used by
// App.tsx's global keydown handler.
//
//   "Mod"  — the portable default: Cmd on macOS / Ctrl elsewhere. Matches
//            metaKey OR ctrlKey — either satisfies it (mirrors CodeMirror's
//            own "Mod" convention), and both may be held at once.
//   "Ctrl"/"Control" — EXACT: requires ctrlKey, independent of Mod. Lets a
//            combo pin down the physical Ctrl key even on macOS.
//   "Cmd"/"Command"/"Meta"/"Super" — EXACT: requires metaKey, independent of
//            Mod.
//   "Alt"  — Option/Alt;  "Shift" — Shift.
//   The final "+"-separated token is the key (e.g. "P", "=", "`", "ArrowLeft").
//   Comma-separate alternatives: "Mod+`, Mod+J".
//
// Matching is EXACT on modifiers: a combo with no Shift token does NOT fire when
// Shift is held, so "Mod+D" (split-right) and "Mod+Shift+D" (split-down) stay
// distinct. The same exactness holds for Ctrl and Meta — "Ctrl+Space" does not
// fire under a stray Cmd, and a combo naming none of Mod/Ctrl/Meta requires
// NEITHER modifier held. Key comparison is case-insensitive (against
// KeyboardEvent.key).
//
// Physical-key matching: on macOS, holding Option (Alt) composes a special
// character — `Alt+S` reports `event.key === "ß"`, `Alt+=` reports `"≠"` — so
// comparing against `event.key` alone makes EVERY Alt combo silently fail. We
// therefore also match against the layout/modifier-independent `event.code`
// (`KeyS`, `Digit1`, `Equal`), which is unaffected by Option. A combo fires if
// EITHER the produced key or the physical key matches.

export interface ParsedCombo {
    mod: boolean    // "Mod" — Cmd on macOS / Ctrl elsewhere; matches metaKey OR ctrlKey
    ctrl: boolean   // "Ctrl"/"Control" — EXACT, ctrlKey only
    meta: boolean   // "Cmd"/"Command"/"Meta"/"Super" — EXACT, metaKey only
    alt: boolean
    shift: boolean
    key: string     // normalized main key, lowercased
}

// Modifier tokens → which flag they set. "Mod" alone keeps the portable fold;
// Ctrl/Control and Cmd/Command/Meta/Super now set their OWN exact flag instead
// of folding into `mod` — that's what lets a combo pin down one physical key
// (e.g. "Ctrl+Space", to dodge a platform hotkey squatting on the portable one).
const MODIFIER_TOKENS: Record<
    string,
    'mod' | 'ctrl' | 'meta' | 'alt' | 'shift'
> = {
    mod: 'mod',
    ctrl: 'ctrl',
    control: 'ctrl',
    cmd: 'meta',
    command: 'meta',
    meta: 'meta',
    super: 'meta',
    alt: 'alt',
    option: 'alt',
    opt: 'alt',
    shift: 'shift',
}

// Friendly aliases → the lowercased KeyboardEvent.key they correspond to.
const KEY_ALIASES: Record<string, string> = {
    esc: 'escape',
    return: 'enter',
    left: 'arrowleft',
    right: 'arrowright',
    up: 'arrowup',
    down: 'arrowdown',
    space: ' ',
    spacebar: ' ',
    plus: '+',
}

function normalizeKey(tok: string): string {
    const t = tok.toLowerCase()
    return KEY_ALIASES[t] ?? t
}

// Punctuation/space `event.code` values → the normalized combo key they map to.
// (Letters/digits/numpad are handled by regex in `codeToKey`; named keys like
// arrows/Enter aren't mangled by Option, so they keep matching via event.key.)
const CODE_KEYS: Record<string, string> = {
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Backquote: '`',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Space: ' ',
    NumpadAdd: '+',
    NumpadSubtract: '-',
    NumpadMultiply: '*',
    NumpadDivide: '/',
    NumpadDecimal: '.',
}

/**
 * The normalized combo key a physical `event.code` corresponds to, independent
 * of layout and modifiers (so `Alt+S` still resolves to "s" on macOS), or null
 * if the code has no stable single-key mapping.
 */
export function codeToKey(code: string | undefined): string | null {
    if (!code) return null
    const letter = /^Key([A-Z])$/.exec(code)
    if (letter) return letter[1].toLowerCase()
    const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)
    if (digit) return digit[1]
    return CODE_KEYS[code] ?? null
}

/** Parse one combo (no commas) into its modifier flags + main key, or null. */
export function parseCombo(combo: string): ParsedCombo | null {
    const parts = combo
        .split('+')
        .map(p => p.trim())
        .filter(p => p.length > 0)
    if (parts.length === 0) return null
    const out: ParsedCombo = {
        mod: false,
        ctrl: false,
        meta: false,
        alt: false,
        shift: false,
        key: '',
    }
    parts.forEach((part, i) => {
        const mod = MODIFIER_TOKENS[part.toLowerCase()]
        // A token counts as a modifier only when it isn't the final (key) token, so
        // "Shift" can still be bound as a literal key if it's last (degenerate).
        if (mod && i < parts.length - 1) out[mod] = true
        else out.key = normalizeKey(part)
    })
    return out.key ? out : null
}

/** Does the event match a single combo (exact modifiers, case-insensitive key)? */
export function matchesCombo(e: KeyboardEvent, combo: string): boolean {
    const p = parseCombo(combo)
    if (!p) return false
    // An explicit Ctrl/Cmd token pins the physical key(s) exactly and makes a co-present "Mod"
    // redundant; otherwise Mod means "at least one of ctrl/meta", and a combo naming none of the
    // three requires neither held.
    if (p.ctrl || p.meta) {
        if (p.ctrl !== e.ctrlKey || p.meta !== e.metaKey) return false
    } else if (p.mod) {
        if (!(e.ctrlKey || e.metaKey)) return false
    } else if (e.ctrlKey || e.metaKey) return false
    if (p.alt !== e.altKey) return false
    if (p.shift !== e.shiftKey) return false
    // Match the produced key OR the physical key — the latter survives Option
    // composing a special character on macOS (Alt+S → "ß", Alt+= → "≠").
    return e.key.toLowerCase() === p.key || codeToKey(e.code) === p.key
}

/**
 * Does the event match a keybinding setting? The setting may list comma-separated
 * alternatives ("Mod+`, Mod+J"); any one matching wins. Empty/undefined → false.
 */
export function matchesKeybinding(
    e: KeyboardEvent,
    setting: string | undefined | null,
): boolean {
    if (!setting) return false
    return setting
        .split(',')
        .some(c => c.trim().length > 0 && matchesCombo(e, c))
}

// ── Authoring helpers (used by the `keybind` autocomplete) ───────────────────

// Modifier tokens offered by the autocomplete. "Mod" is the portable default;
// Cmd/Ctrl/Meta are offered too for users who want an explicit platform key.
export const KEYBIND_MODIFIERS = ['Mod', 'Alt', 'Shift', 'Cmd', 'Ctrl', 'Meta']

// Which family a modifier token belongs to, so the completion can hide a family
// that's already present in the combo (e.g. once "Mod" is typed, drop Cmd/Ctrl too).
// Deliberately COARSER than the matcher's MODIFIER_TOKENS: Mod/Cmd/Ctrl/Meta now
// set three different exact MATCH flags (see the header comment — mod/ctrl/meta
// are independent), but they're still the same "pick one platform-modifier
// spelling" choice from the completion's point of view, so this folds ctrl/meta
// back to "mod" for hiding purposes. Derived from MODIFIER_TOKENS (rather than a
// second hand-copied token list) so the two can't drift on which tokens exist —
// only on how ctrl/meta are grouped once they do.
const MODIFIER_FAMILY: Record<string, string> = Object.fromEntries(
    Object.entries(MODIFIER_TOKENS).map(([token, flag]) => [
        token,
        flag === 'ctrl' || flag === 'meta' ? 'mod' : flag,
    ]),
)

/** The modifier family of a token, or null if the token is a plain key. */
export function modifierFamily(token: string): string | null {
    return MODIFIER_FAMILY[token.trim().toLowerCase()] ?? null
}

// Non-modifier keys offered by the autocomplete, in a sensible display form
// (parseCombo lowercases when matching, so case here is cosmetic).
export const KEYBIND_KEYS: string[] = [
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
    ...'0123456789'.split(''),
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Enter',
    'Escape',
    'Tab',
    'Space',
    'Backspace',
    'Delete',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'Insert',
    'F1',
    'F2',
    'F3',
    'F4',
    'F5',
    'F6',
    'F7',
    'F8',
    'F9',
    'F10',
    'F11',
    'F12',
    '`',
    '-',
    '=',
    '[',
    ']',
    '\\',
    ';',
    "'",
    ',',
    '.',
    '/',
]

/** Display name for a captured KeyboardEvent.key (e.g. " " → "Space", "d" → "D"). */
function displayKey(key: string): string {
    if (key === ' ') return 'Space'
    if (key === 'Spacebar') return 'Space'
    return key.length === 1 ? key.toUpperCase() : key
}

/**
 * Build a combo string from a KeyboardEvent (for the "record shortcut" feature).
 * Returns null for a bare modifier press (Shift/Ctrl/Alt/Meta alone) so the
 * recorder keeps waiting until a real key is struck.
 */
export function eventToCombo(e: KeyboardEvent): string | null {
    if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph'].includes(e.key))
        return null
    const parts: string[] = []
    if (e.metaKey || e.ctrlKey) parts.push('Mod')
    if (e.altKey) parts.push('Alt')
    if (e.shiftKey) parts.push('Shift')
    // Prefer the physical key so Option-composed characters (Alt+S → "ß") record
    // as the key actually pressed; fall back to the produced key for named keys.
    const physical = codeToKey(e.code)
    parts.push(displayKey(physical ?? e.key))
    return parts.join('+')
}

// ── CodeMirror bridge ─────────────────────────────────────────────────────
// toCmKeys() turns a settings combo string into the key string(s) CodeMirror's
// own keymap facet expects (dash-joined, e.g. "Mod-Shift-b"), so an action can
// be wired as a CM keybinding without hand-maintaining a second copy of the
// combo in CM's syntax.

// Reverse of the named-key handling above: our parsed key is lowercased
// ("arrowleft", "escape", " "), but CodeMirror's key strings use its own
// PascalCase names for anything but a literal character — and CM's own
// `normalizeKeyName` re-derives " " from the literal WORD "Space" itself, so
// we must emit that word, never the raw space character.
const CM_KEY_NAMES: Record<string, string> = {
    ' ': 'Space',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    escape: 'Escape',
    enter: 'Enter',
    tab: 'Tab',
    backspace: 'Backspace',
    delete: 'Delete',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    insert: 'Insert',
    f1: 'F1',
    f2: 'F2',
    f3: 'F3',
    f4: 'F4',
    f5: 'F5',
    f6: 'F6',
    f7: 'F7',
    f8: 'F8',
    f9: 'F9',
    f10: 'F10',
    f11: 'F11',
    f12: 'F12',
}

// Our modifier families → the modifier name CodeMirror's normalizeKeyName
// expects. "Mod" is understood by CM itself (it resolves Cmd-vs-Ctrl by
// platform, the same convention this module uses), so it passes straight
// through; "Super" has no CM equivalent, hence the fold to "Meta" via the
// MODIFIER_TOKENS map above.
const CM_MODIFIER_NAMES: Record<
    'mod' | 'ctrl' | 'meta' | 'alt' | 'shift',
    string
> = {
    mod: 'Mod',
    ctrl: 'Ctrl',
    meta: 'Meta',
    alt: 'Alt',
    shift: 'Shift',
}

/**
 * One combo (no commas) → the CodeMirror key string it corresponds to, or null.
 * Mirrors parseCombo's token walk rather than reusing its output, because the
 * modifier ORDER matters here (CM keys read left-to-right same as written) and
 * ParsedCombo discards it in favour of plain booleans.
 */
function comboToCmKey(combo: string): string | null {
    const parts = combo
        .split('+')
        .map(p => p.trim())
        .filter(p => p.length > 0)
    if (parts.length === 0) return null
    const cmParts: string[] = []
    let key = ''
    parts.forEach((part, i) => {
        const family = MODIFIER_TOKENS[part.toLowerCase()]
        if (family && i < parts.length - 1)
            cmParts.push(CM_MODIFIER_NAMES[family])
        else key = normalizeKey(part)
    })
    if (!key) return null
    cmParts.push(CM_KEY_NAMES[key] ?? key)
    return cmParts.join('-')
}

/**
 * Convert a settings keybinding combo string into the CodeMirror key string(s)
 * it corresponds to — one per comma-separated alternative
 * ("Mod+`, Mod+J" → ["Mod-`", "Mod-j"]). Pure, no DOM. Empty/nullish/garbage
 * input → [].
 */
export function toCmKeys(setting: string | undefined | null): string[] {
    if (!setting) return []
    return setting
        .split(',')
        .map(c => c.trim())
        .filter(c => c.length > 0)
        .map(comboToCmKey)
        .filter((k): k is string => k !== null)
}

// Normalized combo keys → the Tauri menu accelerator key token. Anything not here (and not a
// single letter/digit) has no accelerator spelling we trust, so the menu just shows no shortcut.
const ACCELERATOR_KEYS: Record<string, string> = {
    '-': '-',
    '=': '=',
    '[': '[',
    ']': ']',
    '\\': '\\',
    ';': ';',
    "'": "'",
    '`': '`',
    ',': ',',
    '.': '.',
    '/': '/',
    ' ': 'Space',
    enter: 'Enter',
    escape: 'Escape',
    tab: 'Tab',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
}

/**
 * A settings keybinding → the accelerator a native menu item shows beside it
 * ("Mod+Shift+O" → "CmdOrCtrl+Shift+O"). Only the FIRST comma-separated
 * alternative is used — a menu item carries one accelerator. Null when the
 * setting is empty or its key has no accelerator spelling. The webview's own
 * keydown handler still does the work (and preventDefaults, so the menu never
 * double-fires); this only puts the shortcut where a user looks for it.
 */
export function toMenuAccelerator(
    setting: string | undefined | null,
): string | null {
    return comboToAccelerator(setting?.split(',')[0] ?? '')
}

/** Every alternative of a settings keybinding as an accelerator, for a shortcut the system holds
 *  (`quick-jot`). An alternative with no accelerator spelling is left out. */
export function toAccelerators(setting: string | undefined | null): string[] {
    return (setting ?? '')
        .split(',')
        .map(comboToAccelerator)
        .filter((a): a is string => a !== null)
}

function comboToAccelerator(combo: string): string | null {
    const p = parseCombo(combo.trim())
    if (!p) return null
    const key = /^[a-z0-9]$/.test(p.key)
        ? p.key.toUpperCase()
        : /^f([1-9]|1[0-2])$/.test(p.key)
          ? p.key.toUpperCase()
          : ACCELERATOR_KEYS[p.key]
    if (!key) return null
    const mods = [
        p.mod && 'CmdOrCtrl',
        p.meta && 'Cmd',
        p.ctrl && 'Ctrl',
        p.alt && 'Alt',
        p.shift && 'Shift',
    ].filter((m): m is string => !!m)
    return [...mods, key].join('+')
}
