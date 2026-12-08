// app/src/mods/frameDoc.ts: the document a mod view's iframe loads as its `srcdoc`. Pure, no JSX.
// The only script it names is the app's own frame bootstrap (frameBoot.ts); the mod's HTML is set
// as inert markup by that script, and the CSP below blocks every inline handler and script in it.
// The script is classic, not a module: a module script from an opaque origin is a CORS request, and
// the app's origin may refuse it.

/** The sandbox flags of the frame: scripts only. No same-origin, forms, popups or top navigation. */
export const FRAME_SANDBOX = 'allow-scripts'

/** The frame's Content-Security-Policy. `script-src` names only the boot script's URL. */
export function frameCsp(opts: { bootUrl: string; network: boolean }): string {
    return [
        `default-src 'none'`,
        `script-src ${opts.bootUrl}`,
        `style-src 'unsafe-inline'`,
        `img-src data:${opts.network ? ' https:' : ''}`,
        `font-src data:`,
    ].join('; ')
}

function attr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

/**
 * `key` is a per-frame secret the boot script reads from its own tag and stamps on every message it
 * sends; the host drops a message without it, so a document the frame navigated to cannot speak
 * for the mod.
 */
export function frameSrcdoc(opts: { bootUrl: string; network: boolean; key: string }): string {
    return [
        '<!doctype html>',
        '<html>',
        '<head>',
        '<meta charset="utf-8">',
        `<meta http-equiv="Content-Security-Policy" content="${attr(frameCsp(opts))}">`,
        '</head>',
        '<body>',
        `<script src="${attr(opts.bootUrl)}" data-key="${attr(opts.key)}"></script>`,
        '</body>',
        '</html>',
    ].join('\n')
}
