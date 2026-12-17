/* @refresh reload */
import { render } from 'solid-js/web'
import { lazy, type Component } from 'solid-js'
// KaTeX CSS is now loaded lazily alongside the katex JS chunk (see editor/katexLoader.ts),
// so it no longer ships in the entry bundle.
import './fonts'
import { isTauri } from './platform'
import {
    createErrorReporter,
    installErrorReporter,
    MAX_DISTINCT_CAUGHT,
    type AppErrorReport,
} from './errorReport'
import { recordError, setErrorSink } from './recordError'

// First-run takeover: when the bundled app launches with no vault yet, lib.rs injects
// `window.__BISMUTH_FIRST_RUN__` and does NOT start a backend — so we render the intro instead
// of App (which would fire API calls against a backend that isn't there). `?intro=1` forces
// it in dev/browser for previewing. The two branches are code-split so first-run never
// loads App, and a normal launch never loads the intro.
const firstRun =
    (isTauri() &&
        (window as unknown as { __BISMUTH_FIRST_RUN__?: boolean })
            .__BISMUTH_FIRST_RUN__ === true) ||
    new URLSearchParams(window.location.search).has('intro')

// The small window behind the menu bar icon and the jot shortcut (src-tauri/src/menu_bar.rs).
const jotPanel = new URLSearchParams(window.location.search).get('panel') === 'jot'

const Root = lazy((): Promise<{ default: Component }> =>
    firstRun ? import('./intro/VaultIntro') : jotPanel ? import('./jot/JotWindow') : import('./App'),
)

// serverVersion's SSE stream + fallback poll used to start as a module-load side effect, picked
// up transitively via App's import graph; that made the module impossible to import in a headless
// test (bun has no global EventSource, and a module-scope setInterval leaked a live timer into
// every later test). Now it's explicit: call start() once here, at real app boot. Dynamic import
// + the !firstRun gate preserve the original property that the intro takeover never loads
// serverVersion's chunk or talks to a backend that doesn't exist yet (see the comment above).
// Uncaught errors and unhandled rejections go to core's error log (`bismuth errors`) and raise one
// toast each. Installed before anything else boots so a throw during boot is caught too; api and
// the toast store load on the first error, so the entry chunk stays small. First run has no backend.
// Errors the app catches itself (a failed preview, a failure toast) go to the same log as `caught`
// entries through recordError.ts, with no toast of their own: the surface already showed them.
if (!firstRun) {
    const send = (r: AppErrorReport) =>
        import('./api').then(({ api }) => api.reportAppError(r))
    installErrorReporter(
        window,
        createErrorReporter({
            send,
            notify: text =>
                void import('./ui/toastStore').then(({ pushToast }) =>
                    pushToast(text, { tone: 'danger', ttl: 10_000 }),
                ),
        }),
    )
    const caught = createErrorReporter({
        send,
        notify: () => {},
        maxDistinct: MAX_DISTINCT_CAUGHT,
    })
    setErrorSink(r => void caught.report(r))
}

if (!firstRun) {
    import('./serverVersion')
        .then(({ start }) => start())
        .catch(e => {
            // A chunk-load failure here would silently disable ALL live updates (no SSE, no poll) —
            // exactly the outcome this whole refactor exists to avoid, and worse than leaving it an
            // unhandled rejection nobody sees in a packaged app's console. Surface it loudly instead.
            console.error(
                '[boot] failed to start serverVersion (SSE + poll) — live updates disabled',
                e,
            )
            recordError('boot: live updates disabled', e)
        })
}

import { installExternalLinkGuard } from './externalLinks'
import { openExternalUrl } from './appWindow'
import { installSmoothWheel } from './smoothScroll'

installExternalLinkGuard(url => void openExternalUrl(url))

// A mouse-wheel notch glides in every scroller instead of jumping (smoothScroll.ts).
installSmoothWheel()

render(() => <Root />, document.getElementById('root') as HTMLElement)

// First run renders the intro takeover instead of App, so App's boot-ready signal (which dismisses
// the index.html splash) never fires. The intro is its own full-screen themed takeover, so drop the
// splash shortly after it mounts. Normal launches let App dismiss it when its initial data lands.
if (firstRun) {
    setTimeout(
        () =>
            (
                window as unknown as { __bismuthBootReady?: () => void }
            ).__bismuthBootReady?.(),
        350,
    )
}
