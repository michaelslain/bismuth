// app/src/appWindowArgs.ts
// The arguments `openAppWindow` hands the shell's `open_app_window` command (lib.rs). Pure so it
// is unit-testable without pulling in appWindow.ts's toast import (JSX resolution fails under
// `bun test`; pickResult.ts splits out for the same reason).

/** What `open_app_window` takes: the window label (the default capability grants `bismuth-*`),
 *  the app-relative URL, and the backend the window talks to, which the shell injects with the
 *  owner token. */
export type AppWindowArgs = { label: string; url: string; api: string }

/** The backend is the URL's `?api=` (New window pins the opener's, Open folder the new
 *  backend's); without one, the opener's own backend. */
export function appWindowArgs(
    url: string,
    id: string,
    fallbackApi: string,
): AppWindowArgs {
    const query = url.includes('?') ? url.slice(url.indexOf('?')) : ''
    const api = new URLSearchParams(query).get('api') || fallbackApi
    return { label: `bismuth-${id}`, url, api: api.replace(/\/+$/, '') }
}
