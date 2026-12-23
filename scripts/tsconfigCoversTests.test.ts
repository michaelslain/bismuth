// Every gate workspace's tsconfig.json must select every test file under it, or a type error in
// a test passes the typecheck and only shows up when someone opens the file. The app's config files
// (vite.config.ts, .storybook/) sit outside its source folders, so every TS file there is held too.
import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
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

/** The workspace's files that git does not ignore, repo-relative: a checkout also holds build copies. */
const filesOf = async (workspace: string, name: RegExp) => {
    const proc = Bun.spawn(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', workspace], {
        cwd: root,
        stdout: 'pipe',
    })
    const out = await new Response(proc.stdout).text()
    if ((await proc.exited) !== 0) throw new Error(`git ls-files failed in ${workspace}`)
    // a file deleted but not staged is still listed
    return [...new Set(out.split('\0'))].filter(f => name.test(f) && existsSync(join(root, f))).sort()
}

test(
    'app: every TS file, config and Storybook included, is in the typecheck',
    async () => {
        const program = await programFiles('app')
        const found = await filesOf('app', /\.tsx?$/)
        expect(found).toContain('app/vite.config.ts')
        expect(found.filter(f => !program.has(f))).toEqual([])
    },
    60_000,
)

describe('workspace tsconfig covers its tests', () => {
    const all = Promise.all(
        WORKSPACES.map(async w => ({
            w,
            program: await programFiles(w),
            tests: await filesOf(w, /\.test\.tsx?$/),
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
