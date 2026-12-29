/** Ask the app to open a note (optionally scrolled to a heading) via the app-wide `bismuth-open`
 *  event. The ONE dispatcher: nothing else hand-builds this CustomEvent. */
export function openNote(path: string, heading?: string): void {
    window.dispatchEvent(
        new CustomEvent('bismuth-open', { detail: heading ? { path, heading } : path }),
    )
}

/** Ask the sidebar's file tree to expand, select and scroll to a folder (a clicked `[[Folder/]]`
 *  link). A trailing slash on `path` is dropped. */
export function revealFolder(path: string): void {
    window.dispatchEvent(
        new CustomEvent('bismuth-reveal-folder', { detail: path.replace(/\/+$/, '') }),
    )
}

/** Ask the sidebar's file tree to expand down to a file and scroll to its row. A hidden sidebar
 *  stays hidden. */
export function revealFile(path: string): void {
    window.dispatchEvent(new CustomEvent('bismuth-reveal-file', { detail: path }))
}
