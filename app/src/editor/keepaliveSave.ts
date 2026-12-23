// app/src/editor/keepaliveSave.ts
//
// The `fetch` a page-unload flush makes has to survive the page going away — `keepalive: true`
// is what does that — and it has to carry the owner token every other write in api.ts carries,
// or an owner-gated vault (any vault marking content chat-only/hidden) refuses it with a 403 that
// nobody can observe, the tab already closing.
//
// `baseText`, when given, is the disk text the buffer was edited from: core writes only while the
// file still holds it, so an unload save never overwrites lines another writer added since. `from` is
// the file that text was read from (fileOrigin.ts).
//
// Pulled out of Editor.tsx so the request shape — body, headers, keepalive — is one plain object
// a test can inspect without a DOM or a real `fetch`.

import { ownerTokenHeaders } from '../api'

/** Browsers cap the bodies of all in-flight keep-alive requests together at 64 KiB; a request over
 *  the cap is rejected outright. Kept under it with room for the other requests of the page. */
export const KEEPALIVE_BODY_LIMIT = 48 * 1024

export function keepaliveSaveInit(path: string, contents: string, baseText?: string, from?: string): RequestInit {
    return {
        method: 'PUT',
        headers: {
            'Content-Type': 'application/json',
            ...ownerTokenHeaders(),
        },
        body: JSON.stringify(baseText === undefined ? { path, contents } : { path, contents, baseText, from }),
        keepalive: true,
    }
}

/** Whether a keep-alive request with this body is within the browsers' cap (UTF-8 bytes). */
export function keepaliveFits(init: RequestInit): boolean {
    return typeof init.body === 'string' && new TextEncoder().encode(init.body).length <= KEEPALIVE_BODY_LIMIT
}
