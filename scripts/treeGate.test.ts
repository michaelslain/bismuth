// The merge and push narrowing in scripts/treeGate.ts: which tests a merge of two passed trees
// runs, and which a push of a tree that passed the fast tier runs.
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PassRecord } from './passCache'
import { greenBase, intersectSelections, onlySlowFiles, sanitizeGitEnv } from './treeGate'
import type { Selection } from './testGraph'

const files = (...f: string[]): Selection => ({
    all: false,
    files: f,
    reasons: [`picked ${f.join(' ')}`],
})
const all: Selection = { all: true, reason: 'scripts/ changed' }

describe('intersectSelections', () => {
    test('a merge runs only the tests both sides reach', () => {
        const sel = intersectSelections(
            files('a.test.ts', 'b.test.ts'),
            files('b.test.ts', 'c.test.ts'),
        )
        expect(sel.all).toBe(false)
        if (!sel.all) expect(sel.files).toEqual(['b.test.ts'])
    })

    test('disjoint sides run nothing beyond what both always select', () => {
        const sel = intersectSelections(files('a.test.ts'), files('c.test.ts'))
        if (!sel.all) expect(sel.files).toEqual([])
    })

    test('a side that reaches everything leaves the other side picking', () => {
        expect(intersectSelections(all, files('c.test.ts'))).toEqual(
            files('c.test.ts'),
        )
        expect(intersectSelections(files('a.test.ts'), all)).toEqual(
            files('a.test.ts'),
        )
        expect(intersectSelections(all, all)).toEqual(all)
    })
})

describe('greenBase', () => {
    const repo = mkdtempSync(join(tmpdir(), 'bismuth-line-'))
    const git = (...args: string[]) => {
        const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
            cwd: repo,
            encoding: 'utf8',
            env: sanitizeGitEnv(process.env) as NodeJS.ProcessEnv,
        })
        if (r.status !== 0) throw new Error(r.stderr)
        return r.stdout.trim()
    }
    const commit = (name: string) => {
        writeFileSync(join(repo, name), name)
        git('add', '-A')
        git('commit', '-qm', name)
        return git('rev-parse', 'HEAD^{tree}')
    }
    git('init', '-q', '-b', 'main')
    const first = commit('first')
    const second = commit('second')
    git('switch', '-qc', 'side', 'HEAD~1')
    const side = commit('side')
    git('switch', '-q', 'main')
    git('merge', '-q', '--no-ff', '-m', 'merge', 'side')
    commit('landed by hand')
    commit('head')

    const full = (tree: string): PassRecord => ({ tree, tier: 'fast', bun: Bun.version, at: '' })
    const baseOf = (candidates: string[], passes: PassRecord[]) => {
        const cwd = process.cwd()
        process.chdir(repo)
        try {
            return greenBase(candidates, 'fast', passes)?.tree
        } finally {
            process.chdir(cwd)
        }
    }

    test('a base without a pass is stood in for by the newest of its first parents that passed', () => {
        expect(baseOf(['HEAD~1'], [full(first), full(second)])).toBe(second)
        expect(baseOf(['HEAD~1'], [full(first)])).toBe(first)
    })

    test('a commit that only came in through a merge does not stand in', () => {
        expect(baseOf(['HEAD~1'], [full(side)])).toBeUndefined()
        expect(baseOf(['HEAD~1'], [])).toBeUndefined()
    })

    test('a candidate that passed itself comes before any older commit', () => {
        expect(baseOf(['HEAD~3', 'HEAD~1'], [full(first), full(second)])).toBe(second)
        expect(baseOf(['main~4', 'HEAD~1'], [])).toBeUndefined()
    })
})

describe('onlySlowFiles', () => {
    const slow = ['s1.test.ts', 's2.test.ts']

    test('a push of a fast-passed tree runs only the selected slow suites', () => {
        const sel = onlySlowFiles(files('a.test.ts', 's2.test.ts'), slow)
        if (!sel.all) expect(sel.files).toEqual(['s2.test.ts'])
    })

    test('a whole-tier selection becomes every slow suite', () => {
        expect(onlySlowFiles(all, slow)).toEqual({
            all: false,
            files: slow,
            reasons: [],
        })
    })
})
