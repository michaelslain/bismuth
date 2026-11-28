/**
 * How a link printed in the in-app terminal opens.
 *
 * xterm has two kinds of link: an OSC 8 hyperlink a program emits, and a bare URL in the text
 * (the web-links addon finds those). Left to its defaults, an OSC 8 click calls `confirm()` and
 * then `window.open()`: under Tauri `confirm()` routes to the dialog plugin's `confirm` command,
 * which the desktop capability does not grant, and WKWebView swallows `window.open` anyway. Both
 * kinds therefore hand the URI straight to `open` (the app's `openExternalUrl`), with no prompt.
 *
 * xterm itself keeps OSC 8 links to http(s) unless `allowNonHttpProtocols` is set, and the
 * web-links addon only matches http(s) URLs, so `open` sees nothing else.
 */
import type { ILinkHandler } from '@xterm/xterm'

export type OpenUrl = (url: string) => unknown

/** The `linkHandler` option for xterm: OSC 8 hyperlinks. */
export function terminalLinkHandler(open: OpenUrl): ILinkHandler {
    return {
        activate: (event, uri) => {
            event.preventDefault()
            void open(uri)
        },
    }
}

/** The web-links addon's click handler: bare URLs in the terminal's text. */
export function terminalWebLinkActivate(open: OpenUrl): (event: MouseEvent, uri: string) => void {
    return (event, uri) => {
        event.preventDefault()
        void open(uri)
    }
}
