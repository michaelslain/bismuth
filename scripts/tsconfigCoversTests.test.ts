// Every gate workspace's tsconfig.json must select every test file under it, or a type error in
// a test passes the typecheck and only shows up when someone opens the file.
import { describe, expect, test } from 'bun:test'
import { Glob } from 'bun'
import { join, relative } from 'node:path'
import { WORKSPACES } from './treeGate'

const root = join(import.meta.dir, '..')

/** Files the workspace's own tsc (each workspace pins its own version) selects, repo-relative. */
const programFiles = async (workspace: string) => {
    const cwd = join(root, workspace)
    const proc = Bun.spawn(['bunx', 'tsc', '--listFilesOnly'], {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    if (code !== 0) throw new Error(`tsc --listFilesOnly failed in ${workspace}: ${err || out}`)
    return new Set(out.split('\n').filter(Boolean).map(f => relative(root, f)))
}

/** Every test file under the workspace, outside node_modules, repo-relative. */
const testFiles = async (workspace: string) => {
    const found: string[] = []
    const glob = new Glob('**/*.test.{ts,tsx}')
    for await (const f of glob.scan({ cwd: join(root, workspace), onlyFiles: true }))
        if (!f.split('/').includes('node_modules')) found.push(join(workspace, f))
    return found.sort()
}

describe('workspace tsconfig covers its tests', () => {
    const all = Promise.all(
        WORKSPACES.map(async w => ({
            w,
            program: await programFiles(w),
            tests: await testFiles(w),
        })),
    )
    for (const w of WORKSPACES)
        test(
            `${w}: every *.test.ts(x) is in the typecheck`,
            async () => {
                const { program, tests } = (await all).find(r => r.w === w)!
                expect(tests.length).toBeGreaterThan(0)
                const missing = tests.filter(t => !program.has(t))
                expect(
                    missing,
                    `${w}/tsconfig.json leaves these test files out of its typecheck; add their directory to "include" and drop any "exclude" that hides them`,
                ).toEqual([])
            },
            60_000,
        )
})
