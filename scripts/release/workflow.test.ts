import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// release.yml is the one file that can publish and the one that holds the update key, so its
// safety properties are pinned here: permissions, pinned actions, triggers, draft-only release,
// the key's confinement to the sign job, and no event-payload expression inside a script.

const FILE = join(import.meta.dir, '..', '..', '.github', 'workflows', 'release.yml')
const RAW = readFileSync(FILE, 'utf8')

// the pins the plan names, by action
const PINS: Record<string, string> = {
    'actions/checkout': '3d3c42e5aac5ba805825da76410c181273ba90b1',
    'oven-sh/setup-bun': '0c5077e51419868618aeaa5fe8019c62421857d6',
    'actions/upload-artifact': 'cf430e030ddbb5b0abf93d22962f4752f3646cd9',
    'actions/download-artifact': '9000827ccba6bdab643e8b6fd33ac0654aef8333',
    'actions/cache': '55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
}

type Step = { name?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown> }
type Job = {
    needs?: string | string[]
    if?: string
    permissions?: Record<string, string>
    strategy?: { 'fail-fast'?: boolean; matrix?: { include?: { name: string; runner: string }[] } }
    steps: Step[]
}
type Workflow = { on: Record<string, unknown>; permissions?: Record<string, string>; jobs: Record<string, Job> }

const parse = (text: string) => Bun.YAML.parse(text) as Workflow
const needsOf = (j: Job) => (Array.isArray(j.needs) ? j.needs : j.needs ? [j.needs] : [])

/** Every way a text of the workflow breaks the rules; empty when it keeps them. */
export function violations(text: string): string[] {
    const out: string[] = []
    const wf = parse(text)
    if (JSON.stringify(wf.permissions) !== JSON.stringify({ contents: 'read' })) out.push('top-level permissions are not contents: read')
    for (const [name, job] of Object.entries(wf.jobs)) {
        if (name === 'release') {
            if (job.permissions?.contents !== 'write') out.push('release job lacks contents: write')
        } else if (job.permissions) out.push(`job ${name} sets its own permissions`)
    }

    const on = wf.on ?? {}
    const push = on.push as { tags?: string[]; branches?: string[] } | undefined
    if (!push?.tags?.includes('v*')) out.push('no tag trigger v*')
    if (!push?.branches?.includes('build-test/**')) out.push('no build-test/** branch trigger')
    if (!('workflow_dispatch' in on)) out.push('no workflow_dispatch trigger')

    for (const [name, job] of Object.entries(wf.jobs))
        for (const s of job.steps) {
            if (!s.uses) continue
            const [action, ref] = s.uses.split('@')
            if (!ref || PINS[action!] !== ref) out.push(`${action} is not pinned to the planned sha (${ref}) in ${name}`)
        }
    for (const line of text.split('\n'))
        if (/^\s*(?:- )?uses:/.test(line) && !/#\s*v\d\S*\s*$/.test(line)) out.push(`pin has no version comment: ${line.trim()}`)

    for (const [name, job] of Object.entries(wf.jobs)) {
        const body = JSON.stringify(job)
        const keyed = /TAURI_SIGNING_PRIVATE_KEY/.test(body)
        if (keyed && name !== 'sign') out.push(`job ${name} names the update key`)
        if (name === 'sign' && !keyed) out.push('sign job does not use the update key')
        if (/MAC_CERTIFICATE_/.test(body) && name !== 'build') out.push(`job ${name} names the Mac certificate`)
        for (const s of job.steps) {
            if (s.run?.includes('${{')) out.push(`job ${name}: an expression inside run: ${JSON.stringify(s.run.slice(0, 60))}`)
            if (s.run && /set -x|bash -x|\bsh -x/.test(s.run)) out.push(`job ${name}: shell tracing can print a secret`)
        }
    }

    const release = wf.jobs.release
    if (!release) out.push('no release job')
    else {
        const runs = release.steps.map(s => s.run ?? '').join('\n')
        if (!/gh release create[^\n]*--draft/.test(runs)) out.push('release is not created with --draft')
        if (!/--verify-tag/.test(runs)) out.push('release does not --verify-tag')
        if (/gh release (edit|upload)|--draft=false|--latest/.test(runs)) out.push('release job publishes or edits')
        if (!/startsWith\(github\.ref, 'refs\/tags\/v'\)/.test(release.if ?? '')) out.push('release job is not tags only')
        if (!/merge-base --is-ancestor/.test(runs)) out.push('release job does not require the tag commit on main')
        for (const n of ['sign', 'update-test']) if (!needsOf(release).includes(n)) out.push(`release does not need ${n}`)
        const downloads = release.steps.filter(s => s.uses?.startsWith('actions/download-artifact')).map(s => s.with?.name)
        if (downloads.length !== 1 || downloads[0] !== 'signed-release') out.push('release downloads something besides signed-release')
    }

    const build = wf.jobs.build
    const runners = (build?.strategy?.matrix?.include ?? []).map(i => i.runner).sort()
    if (JSON.stringify(runners) !== JSON.stringify(['macos-15-intel', 'macos-26', 'ubuntu-22.04', 'windows-2025'])) out.push(`build runs on ${runners.join(', ')}`)
    if (build?.strategy?.['fail-fast'] !== false) out.push('build is fail-fast')

    const sign = wf.jobs.sign
    if (sign) {
        const runs = sign.steps.map(s => s.run ?? '').join('\n')
        if (!/bun install --frozen-lockfile --ignore-scripts/.test(runs)) out.push('sign installs with project scripts')
        if (/bun run |bun scripts\/(?!release\/manifest)/.test(runs)) out.push('sign runs a project script')
        if (!needsOf(sign).includes('build')) out.push('sign does not need build')
    }
    return out
}

describe('release.yml', () => {
    test('keeps every rule', () => {
        expect(violations(RAW)).toEqual([])
    })

    test('the build steps run in order', () => {
        const steps = parse(RAW).jobs.build!.steps
        const idx = (needle: string) => steps.findIndex(s => `${s.run ?? ''}${s.uses ?? ''}`.includes(needle))
        const order = ['bun install --frozen-lockfile', 'version.ts --tag', 'tauri build', 'repairAppImage.ts', 'collect.ts --out release-out --require-all', 'smoke.ts', 'updateSmoke.ts --make-variant', 'upload-artifact']
        const at = order.map(idx)
        expect(at.every(i => i >= 0)).toBe(true)
        expect([...at].sort((a, b) => a - b)).toEqual(at)
        expect(steps[idx('tauri build')]!.env?.BISMUTH_RELEASE_VERSION).toBeTruthy()
    })

    test('a build without the Mac certificate still builds', () => {
        const step = parse(RAW).jobs.build!.steps.find(s => s.name === 'Mac signing identity')!
        expect(step.run).toContain('[ -z "$MAC_CERTIFICATE_P12" ]')
        expect(step.run).toContain('exit 0')
    })

    // each rule has to be able to fail
    const mutate = (from: string, to: string) => {
        expect(RAW).toContain(from)
        return RAW.replace(from, to)
    }
    test('a write permission at the top is caught', () => {
        expect(violations(mutate('permissions:\n  contents: read', 'permissions:\n  contents: write'))).toContain('top-level permissions are not contents: read')
    })
    test('an unpinned or unplanned action is caught', () => {
        const v = violations(mutate('actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0', 'actions/cache@v4'))
        expect(v.some(x => x.includes('actions/cache is not pinned'))).toBe(true)
    })
    test('a pin hidden behind a trailing comment is caught', () => {
        expect(violations(mutate('actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0', 'actions/cache@v4 # latest')).some(x => x.includes('actions/cache is not pinned'))).toBe(true)
        expect(violations(mutate('actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0', 'evil/action@main # pinned later')).some(x => x.includes('evil/action is not pinned'))).toBe(true)
    })
    test('every Windows job turns autocrlf off before checkout', () => {
        for (const name of ['build', 'update-test']) {
            const steps = parse(RAW).jobs[name]!.steps
            const crlf = steps.findIndex(s => s.run?.includes('core.autocrlf false'))
            expect(crlf).toBeGreaterThan(-1)
            expect(crlf).toBeLessThan(steps.findIndex(s => s.uses?.startsWith('actions/checkout')))
        }
    })
    test('the mac signature check runs before the update test', () => {
        const steps = parse(RAW).jobs['update-test']!.steps
        const at = (n: string) => steps.findIndex(s => s.name === n)
        expect(at('Mac signature check')).toBeGreaterThan(-1)
        expect(at('Mac signature check')).toBeLessThan(at('Update test'))
        expect(steps[at('Mac signature check')]!.run).toContain('codesign --verify --deep --strict')
    })
    test('a pin without its version comment is caught', () => {
        expect(violations(mutate('oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0\n        with:\n          bun-version: 1.4.5\n\n      - name: Linux packages', 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6\n        with:\n          bun-version: 1.4.5\n\n      - name: Linux packages')).some(x => x.includes('no version comment'))).toBe(true)
    })
    test('the key in another job is caught', () => {
        const v = violations(mutate('BISMUTH_RELEASE_VERSION: ${{ steps.version.outputs.version }}', 'BISMUTH_RELEASE_VERSION: ${{ steps.version.outputs.version }}\n          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}'))
        expect(v).toContain('job build names the update key')
    })
    test('a release that is not a draft is caught', () => {
        expect(violations(mutate('--draft --verify-tag', '--verify-tag')).some(x => x.includes('--draft'))).toBe(true)
    })
    test('an event expression inside a script is caught', () => {
        const v = violations(mutate('echo "signed $count files"', 'echo "${{ github.event.head_commit.message }}"'))
        expect(v.some(x => x.includes('an expression inside run:'))).toBe(true)
    })
    test('project scripts in the sign job are caught', () => {
        expect(violations(mutate('bun install --frozen-lockfile --ignore-scripts', 'bun install --frozen-lockfile')).some(x => x.includes('sign installs with project scripts'))).toBe(true)
    })
    test('the release job taking the test files is caught', () => {
        const v = violations(mutate('name: signed-release\n          path: release\n\n      - name: Draft release', 'name: signed-test\n          path: release\n\n      - name: Draft release'))
        expect(v).toContain('release downloads something besides signed-release')
    })
})
