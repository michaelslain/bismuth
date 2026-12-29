// Transparent mode: what the shell says a window became, and what a system cannot do, in words.

/** What a window became when it was asked to go clear (src-tauri/src/see_through.rs, `Ground`). */
export type Ground = 'solid' | 'sharp' | 'blurred'

/** What the person asked for and this system did not give, or null when it gave it all. */
export function limitOf(ground: Ground, blur: number, linux: boolean): string | null {
    if (ground === 'solid')
        return linux
            ? 'transparent mode needs a desktop with a compositor, so this window stays solid'
            : 'transparent mode does not work on this system, so this window stays solid'
    if (ground === 'sharp' && blur > 0)
        return linux
            ? 'on linux your desktop decides the blur, so what is behind this window may stay sharp'
            : 'this system cannot blur what is behind a window, so it stays sharp'
    return null
}

/** Whether a limit is still to be said: from the moment the mode is turned on until it is said. `was` is
 *  the setting before, undefined at launch, when a mode that is on was not turned on just now. */
export const stillUnsaid = (was: boolean | undefined, wanted: boolean, unsaid: boolean): boolean =>
    wanted && (unsaid || was === false)
