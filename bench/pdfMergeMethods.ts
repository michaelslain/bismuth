// bench/pdfMergeMethods.ts — compare the two ways of matching a newer PDF's pages to the old one's
// (core/src/pdfMerge.ts: `algorithm`, the ink comparison, and `ai`, an agent backend reading both).
// Usage: bun bench/pdfMergeMethods.ts --pair <old.pdf> <new.pdf> --truth "1:3 2:4 15:16~ 8:" [--pair … --truth …]
//        [--method algorithm|ai] [--provider <id>] [--model <m>]
// --truth is 1-based `old:new`; `~` marks a page written on since; `old:` is an old page the newer copy
// lacks and `:new` a page only the newer copy has (a page in neither list is read the same way).
// Each pair is copied into a temp vault, so the originals are never touched. Results print as each
// lands; only page numbers are printed, never page text. Exit 1 when `ai` puts any page on a wrong old page.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { argAll, has } from './args'
import { planPdfMerge, type MergePlan } from '../core/src/pdfMerge'
import { MERGE_METHODS, type MergeMethod } from '../core/src/pdfMergePlan'

const USAGE = `usage: bun bench/pdfMergeMethods.ts --pair <old.pdf> <new.pdf> --truth "1:3 2:4 15:16~ 8:" [--pair … --truth …]
         [--method algorithm|ai] [--provider <id>] [--model <m>]
  --truth   1-based old:new page numbers; ~ marks a page written on; old: is only in the old copy, :new only in the newer one
  --method  run one method (default: both)   --provider/--model  the ai backend (default: auto, the backend's own model)`

export type Truth = { pairs: Map<number, number>; written: Set<number> }

/** `1:3 2:4 15:16~ 8:` -> newer page (0-based) to old page (0-based), plus the newer pages written on. */
export function parseTruth(spec: string): Truth {
    const pairs = new Map<number, number>()
    const written = new Set<number>()
    for (const tok of spec.split(/\s+/).filter(Boolean)) {
        const m = /^(\d*):(\d*)(~?)$/.exec(tok)
        if (!m) throw new Error(`bad truth entry "${tok}": expected old:new, old:new~, old: or :new`)
        if (!m[1] || !m[2]) continue
        const old = Number(m[1]) - 1
        const next = Number(m[2]) - 1
        if (old < 0 || next < 0) throw new Error(`bad truth entry "${tok}": pages count from 1`)
        pairs.set(next, old)
        if (m[3]) written.add(next)
    }
    return { pairs, written }
}

export type Score = { newer: number; right: number; wrong: number; replaced: number; marksRight: number; marksOf: number }

/** Score a plan against the truth. Newer pages are the steps that have `from`. */
export function scorePlan(plan: Pick<MergePlan, 'steps'>, truth: Truth): Score {
    const s: Score = { newer: 0, right: 0, wrong: 0, replaced: 0, marksRight: 0, marksOf: 0 }
    const partner = new Map<number, number>() // old page -> its true newer page
    for (const [n, o] of truth.pairs) partner.set(o, n)
    for (const st of plan.steps) {
        if (st.kind === 'only') continue
        s.newer++
        const want = truth.pairs.get(st.from)
        if (st.kind === 'add') {
            if (want === undefined) s.right++
            continue
        }
        if (want === st.page) {
            s.right++
            s.marksOf++
            if ((st.kind === 'update') === truth.written.has(st.from)) s.marksRight++
        } else {
            s.wrong++
            if (!partner.has(st.page)) s.replaced++
        }
    }
    return s
}

function main() {
    const argv = process.argv.slice(2)
    if (has('help') || argv.includes('-h')) {
        console.log(USAGE)
        return
    }
    const pairs: { old: string; next: string; truth: Truth }[] = []
    const truths: string[] = []
    argv.forEach((a, i) => {
        if (a === '--truth') truths.push(argv[i + 1] ?? '')
    })
    const pairAt = argv.flatMap((a, i) => (a === '--pair' ? [i] : []))
    if (!pairAt.length || pairAt.length !== truths.length) {
        console.error(`${pairAt.length ? 'every --pair needs one --truth' : 'give at least one --pair'}\n${USAGE}`)
        process.exit(2)
    }
    const only = argAll('method')[0]
    if (only !== undefined && !(MERGE_METHODS as readonly string[]).includes(only)) {
        console.error(`--method takes ${MERGE_METHODS.join(' or ')}: ${only}`)
        process.exit(2)
    }
    pairAt.forEach((at, k) => {
        const old = argv[at + 1]
        const next = argv[at + 2]
        if (!old || !next || old.startsWith('--') || next.startsWith('--')) {
            console.error(`--pair takes <old.pdf> <new.pdf>\n${USAGE}`)
            process.exit(2)
        }
        try {
            pairs.push({ old, next, truth: parseTruth(truths[k]!) })
        } catch (e) {
            console.error(e instanceof Error ? e.message : String(e))
            process.exit(2)
        }
    })
    return run(pairs, (only as MergeMethod | undefined) ? [only as MergeMethod] : [...MERGE_METHODS])
}

async function run(pairs: { old: string; next: string; truth: Truth }[], methods: MergeMethod[]) {
    const provider = argAll('provider')[0]
    const model = argAll('model')[0]
    let aiWrong = 0
    for (const [i, p] of pairs.entries()) {
        const vault = mkdtempSync(join(tmpdir(), 'pdf-merge-methods-'))
        try {
            mkdirSync(join(vault, 'incoming'))
            copyFileSync(p.old, join(vault, 'old.pdf'))
            copyFileSync(p.next, join(vault, 'incoming', 'new.pdf'))
            const lines = ['pdfMerge:', ...(provider ? [`  provider: ${provider}`] : []), ...(model ? [`  model: ${JSON.stringify(model)}`] : [])]
            writeFileSync(join(vault, '.settings'), lines.length > 1 ? `${lines.join('\n')}\n` : '')
            for (const method of methods) {
                const t0 = Date.now()
                try {
                    const plan = await planPdfMerge(vault, 'old.pdf', { file: 'incoming/new.pdf' }, { method })
                    const sc = scorePlan(plan, p.truth)
                    if (method === 'ai') aiWrong += sc.wrong
                    console.log(
                        `pair ${i + 1} ${method}: right ${sc.right}/${sc.newer}, on wrong old page ${sc.wrong}, old-only pages overwritten ${sc.replaced}, changed marks right ${sc.marksRight}/${sc.marksOf}, ${((Date.now() - t0) / 1000).toFixed(1)} s`,
                    )
                } catch (e) {
                    console.log(`pair ${i + 1} ${method}: failed after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${e instanceof Error ? e.message : String(e)}`)
                    if (method === 'ai') aiWrong++
                }
            }
        } finally {
            rmSync(vault, { recursive: true, force: true })
        }
    }
    if (aiWrong > 0) process.exit(1)
}

if (import.meta.main) await main()
