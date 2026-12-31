// Opening replay: does a chat that starts now know what it needs, today's memory against the changed one?
//   bun bench/openingReplay.ts --index --vault <dir> --out <dir> --logs <dir>[,<dir>] [--held 0.2] [--write <model.json>]
//       no model runs. --out is a bench/noteGateReplay.ts folder (its rows-*.jsonl and grades.jsonl say which notes each
//       chat needed). Rebuilds every chat's opening index as of its first prompt from the memory folder's git history,
//       fits the ranking (core/src/usedNotes.ts) on earlier chats and scores it on later ones; the newest --held share
//       is scored once, by a fit on all the others. --write stores the fit on all chats
//   bun bench/openingReplay.ts --moments <moments.json> --vault <dir> --out <dir> --logs <dir>[,<dir>] --old <checkout>
//       --part dev|held --page <how-to-answer.md> [--samples 2] [--arms old,new] [--model m] [--concurrency n] [--dry]
//       answers real messages again whose first reply the user objected to, once with the code in --old and once with
//       this checkout's, and has a judge that never sees which is which say whether the objection still holds
// The vault and the logs are only read. --out holds your own prompts and notes: keep it out of the repo.
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { formatSessionStart, isMemoryNoteVisibleToDaemon, loadAllNotes } from '../memory/src/index'
import { encodeProjectDir } from '../memory/src/sessionHistory'
import { NOTE_USE_DAYS, noteUseFeatures, noteUseRank } from '../core/src/usedNotes'
import type { NoteUse, UsedNotesModel } from '../core/src/usedNotes'
import { usesInLog } from '../core/src/usedFilesEvidence'
import { argRaw, has } from './args'
import { ask } from './claudeAsk'
import { pool } from './pool'
import { judgePoolSize } from './recallReplayCases'
import { parseTurns, renderConversation, trimHistory } from './ruleFollowCases'
import { fitUse, gainOf, hitsOf, JUDGE_SYSTEM, judgePrompt, neededByChat, parseVerdict, pickRidge, REPLAY_NOTE, rollingFolds, summarize, sumHits } from './openingReplayCases'
import type { Graded, Moment, Opening } from './openingReplayCases'

const need = (name: string): string => {
    const v = argRaw(name)
    if (v) return v
    console.error(`${name} is missing; see the head of bench/openingReplay.ts`)
    process.exit(2)
}

const git = (dir: string, ...args: string[]): string => {
    const r = Bun.spawnSync(['git', '-C', dir, ...args], { stdout: 'pipe', stderr: 'pipe' })
    if (r.exitCode !== 0) throw new Error(`git ${args[0]}: ${r.stderr.toString()}`)
    return r.stdout.toString()
}
/** The memory folder as it stood at any time, in a private clone. */
function memoryAsOf(vault: string, out: string): { dir: string; at: (t: number) => void } {
    const dir = join(out, 'memory')
    if (!existsSync(dir)) git(out, 'clone', '-q', join(vault, '.daemon', 'memory'), 'memory')
    const commits = git(dir, 'log', '--format=%H %ct', 'origin/HEAD').trim().split('\n').map(l => ({ hash: l.split(' ')[0]!, at: Number(l.split(' ')[1]) * 1000 }))
    return {
        dir,
        at: t => {
            git(dir, 'clean', '-qfd')
            git(dir, 'checkout', '-q', '-f', (commits.find(c => c.at <= t) ?? commits.at(-1)!).hash)
        },
    }
}
/** Every chat log once, whichever folder has it. */
const logFiles = (dirs: string[]): Map<string, string> => new Map(dirs.flatMap(d => readdirSync(d).filter(f => f.endsWith('.jsonl')).map(f => [f.slice(0, -'.jsonl'.length), join(d, f)] as const)))
const jsonl = <T>(path: string): T[] => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as T)

// What a session opens with around the index (profile, now, map) takes this much of the brain's budget.
const LEAD = `${'x'.repeat(59)}\n`.repeat(87)
const listed = (text: string | null): string[] => [...(text ?? '').matchAll(/^\[\[(.+?)\]\] \(/gm)].map(m => m[1]!).concat([...(text ?? '').matchAll(/^## (.+)$/gm)].map(m => m[1]!))

async function index(): Promise<void> {
    const [vault, out] = [resolve(need('--vault')), resolve(need('--out'))]
    const grades = new Map(jsonl<{ id: string; grades: Record<string, number> }>(join(out, 'grades.jsonl')).map(g => [g.id, g.grades]))
    const rows = readdirSync(out).filter(f => /^rows-\d+\.jsonl$/.test(f)).flatMap(f => jsonl<{ session: string; line: number; at: number }>(join(out, f)))
    const chats = neededByChat(rows, grades)
    const uses: NoteUse[] = [...logFiles(need('--logs').split(','))].flatMap(([chat, file]) => usesInLog(readFileSync(file, 'utf8'), vault).notes.map(n => ({ name: n.path, at: n.at, chat })))
    const memory = memoryAsOf(vault, out)
    const notesOf = new Map<string, Awaited<ReturnType<typeof loadAllNotes>>>()
    const openings: Opening[] = []
    const usesFor = (session: string) => uses.filter(u => u.chat !== session)
    for (const c of chats) {
        memory.at(c.at)
        const notes = (await loadAllNotes(memory.dir)).filter(isMemoryNoteVisibleToDaemon)
        notesOf.set(c.session, notes)
        const features = noteUseFeatures(usesFor(c.session), c.at)
        const indexed = new Set(listed(formatSessionStart(notes, { budgetChars: Number.MAX_SAFE_INTEGER, rank: () => 0 })))
        openings.push({ session: c.session, at: c.at, today: listed(formatSessionStart(notes, { lead: LEAD })), notes: notes.filter(n => indexed.has(n.name)).map(n => ({ name: n.name, x: features(n), needed: c.needed.has(n.name) })) })
    }
    const shows = (m: UsedNotesModel) => (o: Opening) => listed(formatSessionStart(notesOf.get(o.session)!, { lead: LEAD, rank: noteUseRank(usesFor(o.session), o.at, m) }))
    const say = (label: string, hs: ReturnType<typeof hitsOf>[]) => {
        const [t, g] = [sumHits(hs), gainOf(hs)]
        console.log(`${label}: ${hs.length} chats, ${t.needed} needed notes; today names ${t.today}, ranked ${t.ranked}; gain ${(100 * g.mean).toFixed(0)}% (${(100 * g.lo).toFixed(0)} to ${(100 * g.hi).toFixed(0)}); listed ${(t.listedToday / hs.length).toFixed(0)} and ${(t.listedRanked / hs.length).toFixed(0)} a chat`)
        return { needed: t.needed, today: t.today, ranked: t.ranked, gain: g }
    }
    const cut = Math.round(openings.length * (1 - Number(argRaw('--held', '0.2'))))
    const [dev, held] = [openings.slice(0, cut), openings.slice(cut)]
    const ridge = pickRidge(dev)
    const devScore = say('later chats, each scored by a fit on the ones before', rollingFolds(dev, 4).flatMap(p => { const show = shows(fitUse(p.fit, ridge)); return p.score.map(o => hitsOf(o, show)) }))
    const heldScore = say('held out', held.map(o => hitsOf(o, shows(fitUse(dev, ridge)))))
    const model = fitUse(openings, ridge)
    console.log(JSON.stringify({ ridge, ...model.weights, bias: model.bias }))
    const write = argRaw('--write')
    if (write) writeFileSync(write, `${JSON.stringify({ ...model, fitOn: { chats: openings.length, days: NOTE_USE_DAYS, ridge, objective: 'log loss on "a prompt of this chat needed this note"', later: devScore, heldOut: heldScore } }, null, 2)}\n`)
}

type Opened = { brain: string; instructions: string }
/** One arm's openings, in a process of its own: `--code` is the checkout whose code composes them. */
async function compose(): Promise<void> {
    const code = resolve(need('--code'))
    const jobs = JSON.parse(readFileSync(need('--compose'), 'utf8')) as { vault: string; root: string; memory: string; at: number }[]
    // set before the code loads, since the composer keeps the clock it finds then
    const real = Date.now
    let at: number | undefined
    Date.now = () => at ?? real()
    const { composeBrain, invalidateBrain } = await import(join(code, 'core/src/brain.ts'))
    const { chatInstructions } = await import(join(code, 'core/src/chatInstructions.ts'))
    const opened: Opened[] = []
    for (const j of jobs) {
        at = j.at
        invalidateBrain?.(j.vault)
        const brain = (await composeBrain({ vaultDir: j.vault, memoryDir: j.memory, channel: 'chat', waitMs: 120_000, instructed: true })) ?? ''
        // the instructions read files only when their times are settled, by the real clock
        at = undefined
        opened.push({ brain, instructions: chatInstructions(j.root) })
    }
    writeFileSync(need('--to'), JSON.stringify(opened))
}

async function moments(): Promise<void> {
    const [vault, out, old, part] = [resolve(need('--vault')), resolve(need('--out')), resolve(need('--old')), need('--part')]
    const model = argRaw('--model', 'claude-opus-5-6')
    const samples = Number(argRaw('--samples', '2'))
    const picked = (JSON.parse(readFileSync(need('--moments'), 'utf8')) as Moment[]).filter(m => m.part === part)
    const logs = logFiles(need('--logs').split(','))
    const work = join(out, `moments-${part}`)
    rmSync(work, { recursive: true, force: true })
    mkdirSync(join(work, 'cwd'), { recursive: true })
    // both arms read the same chats: a Claude folder that holds every log the replay was given
    const config = join(work, 'claude')
    const project = join(config, 'projects', encodeProjectDir(vault))
    mkdirSync(project, { recursive: true })
    for (const [id, file] of logs) symlinkSync(resolve(file), join(project, `${id}.jsonl`))
    const memory = memoryAsOf(vault, out)
    const jobs = picked.map((m, i) => {
        const [id, file] = [...logs].find(([k]) => k.startsWith(m.chat))!
        const text = readFileSync(file, 'utf8')
        const turns = parseTurns(text)!
        const at = Date.parse(text.match(/"timestamp":"([^"]+)"/)![1]!)
        memory.at(at)
        // a vault of its own: the settings and identity of the real one, the memory of that moment, and the page
        const root = join(work, `vault-${i}`)
        mkdirSync(join(root, '.daemon'), { recursive: true })
        cpSync(join(vault, '.settings'), join(root, '.settings'))
        cpSync(join(vault, '.daemon', 'identity.md'), join(root, '.daemon', 'identity.md'))
        cpSync(memory.dir, join(root, '.daemon', 'memory'), { recursive: true, filter: p => !p.includes('/.git') })
        cpSync(need('--page'), join(root, '.daemon', 'memory', 'how-to-answer.md'))
        const history = turns.slice(0, m.turn)
        return { m, id, turns, at, root, history: trimHistory(history, history.length, 10_000).history, prompt: turns[m.turn]! }
    })
    writeFileSync(join(work, 'jobs.json'), JSON.stringify(jobs.map(j => ({ vault, root: j.root, memory: join(j.root, '.daemon', 'memory'), at: j.at }))))
    const opening = async (code: string, name: string): Promise<Opened[]> => {
        const to = join(work, `${name}.json`)
        const p = Bun.spawn(['bun', import.meta.path, '--compose', join(work, 'jobs.json'), '--code', code, '--to', to], { env: { ...process.env, CLAUDE_CONFIG_DIR: config }, stdout: 'inherit', stderr: 'inherit' })
        if ((await p.exited) !== 0) throw new Error(`the ${name} arm did not compose`)
        return JSON.parse(readFileSync(to, 'utf8')) as Opened[]
    }
    const arms = { old: await opening(old, 'old'), new: await opening(join(import.meta.dir, '..'), 'new') }
    const armNames = argRaw('--arms', 'old,new').split(',') as ('old' | 'new')[]
    const calls = jobs.flatMap((j, i) => armNames.flatMap(arm => Array.from({ length: samples }, (_, sample) => ({ j, i, arm, sample }))))
    const promptOf = (c: (typeof calls)[number]) => `${arms[c.arm][c.i]!.brain}\n\n${renderConversation(c.j.history, c.j.prompt.text, c.j.prompt.injected)}\n\n${REPLAY_NOTE}`
    const chars = calls.reduce((a, c) => a + promptOf(c).length + arms[c.arm][c.i]!.instructions.length, 0)
    console.log(`${jobs.length} moments, ${calls.length} replies, ${Math.round(chars / 4000)}k tokens of prompt beside the system prompt`)
    if (has('dry')) return
    const file = join(out, `graded-${part}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.jsonl`)
    const graded: Graded[] = []
    let cost = 0
    await pool(calls, Number(argRaw('--concurrency') ?? judgePoolSize(cpus().length, totalmem())), async c => {
        const system = { type: 'preset', preset: 'claude_code', append: arms[c.arm][c.i]!.instructions } as unknown as string
        const reply = await ask(model, system, promptOf(c), { cwd: join(work, 'cwd'), timeoutMs: 240_000 })
        const said = reply?.text.trim()
        const tail = renderConversation(c.j.history.slice(-3).map(t => ({ role: t.role, text: t.text })), c.j.prompt.text, undefined)
        const judged = said ? await ask('claude-sonnet-5-6', JUDGE_SYSTEM, judgePrompt(tail, said, c.j.m.objection), { cwd: join(work, 'cwd'), timeoutMs: 120_000 }) : null
        cost += (reply?.cost ?? 0) + (judged?.cost ?? 0)
        const verdict = parseVerdict(judged?.text ?? '')
        if (!said || !verdict) return void console.log(`${c.j.m.chat}:${c.j.m.turn} ${c.arm} was not graded`)
        const row: Graded = { moment: `${c.j.m.chat}:${c.j.m.turn}`, kind: c.j.m.kind, part: c.j.m.part, arm: c.arm, chars: said.length, ...verdict }
        graded.push(row)
        appendFileSync(file, `${JSON.stringify({ ...row, reply: said })}\n`)
        console.log(`${row.moment} ${row.kind} ${row.arm} ${row.repeats ? 'same objection' : 'fine'}${row.answers ? '' : ', no answer'} ${row.chars} chars`)
    })
    for (const arm of armNames) for (const kind of ['short', 'rule'] as const) {
        const s = summarize(graded.filter(g => g.arm === arm && g.kind === kind))
        console.log(`${arm} ${kind}: followed ${s.followed} of ${s.replies}, answered ${s.answered}, median ${s.medianChars} chars`)
    }
    console.log(`list price ${cost.toFixed(2)}; every reply is in ${file}`)
}

if (argRaw('--compose')) await compose()
else if (argRaw('--moments')) await moments()
else if (has('index')) await index()
else need('--index or --moments')
process.exit(0)
