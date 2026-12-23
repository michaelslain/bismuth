// A file dropped on a terminal from the browser or OS has only a basename, never a filesystem
// path, so its bytes go into the vault and the path they land at is what gets typed.
import { api } from './api'
import { attachmentTarget } from './attachmentPath'
import { pushFailureToast } from './ui/toastStore'
import { vaultRoot } from './vaultRoot'

/** Upload a dropped file into the attachment folder and return its absolute path (the terminal's
 *  cwd is the vault root). A failure shows a toast and returns '' so the caller skips it. */
export async function uploadDroppedFile(
    file: File,
    folder: string,
    upload: (target: string, bytes: ArrayBuffer) => Promise<string> = api.uploadAsset,
    readRoot: () => Promise<string> = vaultRoot,
): Promise<string> {
    try {
        const bytes = await file.arrayBuffer()
        // A terminal has no note, so a "." folder is the vault root.
        const rel = await upload(attachmentTarget(folder, file.name, null), bytes)
        const root = await readRoot()
        return root ? `${root}/${rel}` : rel
    } catch (e) {
        pushFailureToast(`couldn't add ${file.name}: ${(e as Error).message}`, e)
        return ''
    }
}
