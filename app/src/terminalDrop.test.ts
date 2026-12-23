import { expect, test } from 'bun:test'
import { uploadDroppedFile } from './terminalDrop'
import { toasts } from './ui/toastStore'

const root = async () => '/v'

test('the "." folder drops into the vault root, a note having no part in it', async () => {
    const targets: string[] = []
    const upload = async (t: string) => (targets.push(t), t)
    expect(await uploadDroppedFile(new File(['x'], 'a.png'), '.', upload, root)).toBe('/v/a.png')
    expect(targets).toEqual(['a.png'])
})

test('a drop that cannot be uploaded says so', async () => {
    const upload = () => Promise.reject(new Error('disk full'))
    expect(await uploadDroppedFile(new File(['x'], 'a.png'), 'attachments', upload, root)).toBe('')
    expect(toasts().at(-1)?.message).toBe("couldn't add a.png: disk full")
})
