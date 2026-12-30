// A temp folder for the tests of one file, so that what other files left in theirs, such as copies made for agents,
// is not seen there, and what these leave is seen by no other file.
import { afterAll, beforeAll } from 'bun:test'
import { tempDir } from '../tempDirs'

export function useOwnTemp(): void {
    let before: string | undefined
    beforeAll(() => {
        before = process.env.TMPDIR
        process.env.TMPDIR = tempDir('own-')
    })
    afterAll(() => {
        if (before === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = before
    })
}
