// Chat learning: what the hourly read of chats costs over real days, and what memory then knows.
//   bun bench/chatLearning.ts --replay --vault <dir> --logs <dir> --out <dir> --from <ISO time> --days <n> [--dry]
//       runs the dream of this checkout once for every hour of those days that held chat text, on a throwaway vault
//       with the memory as it was at --from, each run seeing the chats only up to its own hour. Appends one line a run
//       to <out>/runs.jsonl, and goes on after the last one when started again
//   bun bench/chatLearning.ts --facts --vault <dir> --logs <dir> --out <dir> --from <ISO time> --days <n>
//       has a model list what the person said about themselves and their work in those days, then say which of it the
//       memory holds: at the start, at the end as it really was, and at the end of the replay
//   bun bench/chatLearning.ts --pointers --vault <dir> --logs <dir>
//       no model: how many prompts were given a past chat to open, and how many of those chats were opened
// A chat the vault keeps from the daemon is left out of all three. The vault and the logs are only read. --out holds real chats and notes: keep it out of the repo.
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { encodeProjectDir } from '../memory/src/sessionHistory'
import { bismuthHome } from '../core/src/bismuthHome'
import { chatLogs } from '../core/src/hiddenInChats'
import { argRaw, has } from './args'
import { chatHours, costOf, cutLog, parseHeld, pointerUse } from './chatLearningCases'

const HOUR = 3_600_000
const need = (name: string): string => {
    const v = argRaw(name)
    if (v) return v
    console.error(`${name} is missing; see the head of bench/chatLearning.ts`)
    process.exit(2)
}
const git = (dir: string, ...args: string[]): string => {
    const r = Bun.spawnSync(['git', '-C', dir, ...args], { stdout: 'pipe', stderr: 'pipe' })
    if (r.exitCode !== 0) throw new Error(`git ${args[0]}: ${r.stderr.toString()}`)
    return r.stdout.toString().trim()
}
const vault = resolve(need('--vault'))
const logs = resolve(need('--logs'))

/** The logs of the chats the daemon may learn from by what the vault says today, without the sessions it started itself. */
async function openChatFiles(): Promise<{ id: string; lines: string[] }[]> {
    const { claudesPart, openChats } = await import('../daemon/src/daemon/newChats')
    const { vaultPaths } = await import('../daemon/src/lib/config')
    const own = new Set(['session-ids', 'session-ids-legacy'].flatMap(f => (existsSync(join(vault, '.daemon', f)) ? readFileSync(join(vault, '.daemon', f), 'utf8').split('\n') : [])))
    const ids = readdirSync(logs)
        .filter(f => f.endsWith('.jsonl') && !f.startsWith('agent-'))
        .map(f => f.slice(0, -'.jsonl'.length))
        .filter(id => !own.has(id))
    const open = await openChats(vaultPaths(vault), chatLogs(logs, ids))
    console.log(`${ids.length} chats, ${open.size} of them open to the daemon`)
    return ids
        .filter(id => open.has(id))
        .map(id => ({ id, lines: readFileSync(join(logs, `${id}.jsonl`), 'utf8').split('\n').filter(Boolean) }))
        .filter(c => claudesPart(c.lines).length > 0)
}

const memoryAt = (at: number): string => git(join(vault, '.daemon', 'memory'), 'rev-list', '-1', `--before=${Math.floor(at / 1000)}`, 'HEAD')

async function replay(): Promise<void> {
    const out = resolve(need('--out'))
    const from = Date.parse(need('--from'))
    const to = from + Number(need('--days')) * 24 * HOUR
    const machine = join(out, 'machine')
    // the daemon's own files of this run, not the machine's; the vaults it knows are the real ones, for what they hide
    const known = join(bismuthHome('daemon'), 'vaults.json')
    mkdirSync(machine, { recursive: true, mode: 0o700 })
    if (existsSync(known)) cpSync(known, join(machine, 'vaults.json'))
    process.env.BISMUTH_DAEMON_DIR = machine
    const chats = await openChatFiles()
    const hours = chatHours(chats.map(c => c.lines), from, to)
    console.log(`${hours.length} hours with chat text, ${hours.reduce((n, h) => n + h.chars, 0)} characters`)
    if (has('dry')) return

    mkdirSync(out, { recursive: true })
    chmodSync(out, 0o700)
    const root = join(out, 'vault')
    const runs = join(out, 'runs.jsonl')
    const done = existsSync(runs) ? readFileSync(runs, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { at: number }).at(-1)?.at ?? 0 : 0
    const { vaultPaths } = await import('../daemon/src/lib/config')
    const { collectNewChats, noteLearning, substituteNewChats } = await import('../daemon/src/daemon/newChats')
    const { resolveBrainAgenda, substituteBrainReport } = await import('../daemon/src/daemon/brainReport')
    const { advanceIncrementalCheckpoints, resolveIncrementalRun } = await import('../daemon/src/daemon/incrementalCron')
    const { buildCronPrompt, substituteNowFacts } = await import('../daemon/src/daemon/cronPrompt')
    const { reconcileSeeds } = await import('../daemon/src/daemon/seeds')
    const { loadCronJobs } = await import('../daemon/src/daemon/cron')
    const { sendMessage, sessionSeams } = await import('../daemon/src/daemon/session')
    const { commitVault } = await import('../core/src/backup')
    // auto mode, not the daemon's bypass: a session an agent starts may be held to it, and then falls back to asking
    const query = sessionSeams.query
    sessionSeams.query = q => query({ ...q, options: { ...q.options, permissionMode: 'auto', allowDangerouslySkipPermissions: false } })
    const ctx = { ...vaultPaths(root), learnsFromChats: true }
    if (!done) {
        rmSync(root, { recursive: true, force: true })
        mkdirSync(join(root, '.daemon'), { recursive: true })
        writeFileSync(join(root, '.settings'), 'daemon:\n  enabled: true\n  saveSessions: true\n')
        cpSync(join(vault, '.daemon', 'identity.md'), join(root, '.daemon', 'identity.md'))
        git(out, 'clone', '-q', '--no-hardlinks', join(vault, '.daemon', 'memory'), join(root, '.daemon', 'memory'))
        git(ctx.memoryDir, 'checkout', '-q', '-B', 'main', memoryAt(from))
        git(ctx.memoryDir, 'remote', 'remove', 'origin')
        await reconcileSeeds(ctx)
        writeFileSync(join(root, 'readme.md'), 'A vault for a test.\n')
        await commitVault(root, 'start')
        noteLearning(ctx, from)
    }
    const dream = (await loadCronJobs(ctx)).find(j => j.file === 'dream')!
    // the vault and the memory count as looked at, so that a run holds the chats and the daily upkeep, nothing else
    if (!done) await advanceIncrementalCheckpoints(ctx, await resolveIncrementalRun(ctx, dream, { newChats: true }))

    const claude = join(out, 'claude')
    const folder = join(claude, 'projects', encodeProjectDir(root))
    const real = process.env.CLAUDE_CONFIG_DIR
    const sessions = join(real || join(homedir(), '.claude'), 'projects', encodeProjectDir(root))
    /** `read` with the cut logs as the chats; the run itself keeps the real sign-in. */
    const atTheCopies = async <T>(read: () => Promise<T>): Promise<T> => {
        process.env.CLAUDE_CONFIG_DIR = claude
        try {
            return await read()
        } finally {
            if (real === undefined) delete process.env.CLAUDE_CONFIG_DIR
            else process.env.CLAUDE_CONFIG_DIR = real
        }
    }
    for (const h of hours) {
        if (h.end <= done) continue
        rmSync(folder, { recursive: true, force: true })
        mkdirSync(folder, { recursive: true })
        for (const c of chats) {
            const cut = cutLog(c.lines, h.end, root)
            if (!cut.lines.length) continue
            writeFileSync(join(folder, `${c.id}.jsonl`), `${cut.lines.join('\n')}\n`)
            utimesSync(join(folder, `${c.id}.jsonl`), cut.last / 1000, cut.last / 1000)
        }
        const fresh = await atTheCopies(() => collectNewChats(ctx, h.end + HOUR))
        if (!fresh.chars) {
            console.log(`${new Date(h.end).toISOString()} nothing may be read`)
            continue
        }
        const agenda = await resolveBrainAgenda(ctx)
        const plan = await resolveIncrementalRun(ctx, dream, { newChats: true })
        const body = await substituteNowFacts(substituteBrainReport(plan.prompt ?? dream.prompt, agenda.text), ctx)
        const prompt = buildCronPrompt({ jobName: 'dream', body: substituteNewChats(body, fresh), memoryDir: ctx.memoryDir, notify: false })
        const started = Date.now()
        const reply = await sendMessage(prompt, ctx, { tier: dream.tier, effort: dream.effort, timeoutSecs: dream.timeout, newSession: true })
        const ok = reply.result.includes('[CRON_RESULT:SUCCESS]')
        if (ok) {
            await atTheCopies(async () => fresh.advance())
            await advanceIncrementalCheckpoints(ctx, plan)
        }
        const used = costOf(readFileSync(join(sessions, `${reply.sessionId}.jsonl`), 'utf8').split('\n'))
        const row = { at: h.end, ok, chats: fresh.chats, chars: fresh.chars, seconds: Math.round((Date.now() - started) / 1000), ...used, report: reply.result.split('\n').find(l => l.includes('chats=')) ?? '' }
        appendFileSync(runs, `${JSON.stringify(row)}\n`)
        console.log(`${new Date(h.end).toISOString()} ${ok ? 'ok' : 'FAILED'} ${fresh.chats} chats ${fresh.chars} chars ${row.seconds}s ${used.calls} calls list ${used.list.toFixed(2)} ${row.report}`)
    }
    const all = readFileSync(runs, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { list: number; ok: boolean })
    console.log(`${all.length} runs, ${all.filter(r => !r.ok).length} failed, list ${all.reduce((n, r) => n + r.list, 0).toFixed(2)}`)
}

const LISTER = `You read chats between one person and an assistant and list what the person said that will still matter to an assistant weeks later: who they are, what they like and dislike, what they decided and why, what they are working on and how far it is, people, dates, corrections of how the assistant works. One fact a line, in one plain sentence that stands on its own, with the date. Only what the person's own words say or confirm. Leave out what matters for that moment only. Print the lines and nothing else.`
const CHECKER = `You are given an assistant's memory notes and a numbered list of facts. For each fact say whether the notes hold it: "yes" when a note says it or plainly implies it, "part" when a note holds some of it, "no" otherwise. Print one line a fact, "<number> yes|part|no", and nothing else.`

async function facts(): Promise<void> {
    const out = resolve(need('--out'))
    const from = Date.parse(need('--from'))
    const to = from + Number(need('--days')) * 24 * HOUR
    const { messagesOf } = await import('../daemon/src/daemon/newChats')
    const { ask } = await import('./claudeAsk')
    const model = argRaw('--model', 'claude-sonnet-5-6')
    const file = join(out, 'facts.txt')
    if (!existsSync(file)) {
        const texts = (await openChatFiles())
            .map(c => messagesOf(c.lines).filter(m => m.at >= from && m.at < to).map(m => `${m.who} (${new Date(m.at).toISOString().slice(0, 10)}): ${m.text}`).join('\n\n'))
            .filter(Boolean)
        const lists = await Promise.all(texts.map(t => ask(model, LISTER, t, { cwd: tmpdir(), timeoutMs: 300_000 })))
        writeFileSync(file, `${lists.flatMap(l => (l?.text ?? '').split('\n')).map(l => l.replace(/^[-*\d.]+\s+/, '').trim()).filter(l => l.length > 20).join('\n')}\n`)
    }
    const list = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    const work = join(out, 'vault', '.daemon', 'memory')
    const at = (dir: string, rev: string) => git(dir, 'ls-tree', '-r', '--name-only', rev).split('\n').filter(f => f.endsWith('.md')).map(f => `# ${f}\n${git(dir, 'show', `${rev}:${f}`)}`).join('\n\n')
    // the runs write the notes without a commit
    git(work, 'add', '-A')
    git(work, '-c', 'user.name=bench', '-c', 'user.email=bench@localhost', 'commit', '-qm', 'replayed', '--allow-empty', '--no-verify')
    const own = join(vault, '.daemon', 'memory')
    const arms = { start: at(own, memoryAt(from)), old: at(own, memoryAt(to)), new: at(work, 'HEAD') }
    const asked = list.map((f, i) => `${i + 1}. ${f}`).join('\n')
    const held = await Promise.all(Object.entries(arms).map(async ([arm, notes]) => [arm, parseHeld((await ask(model, CHECKER, `${notes}\n\n---\n\nThe facts:\n${asked}`, { cwd: tmpdir(), timeoutMs: 600_000 }))?.text ?? '')] as const))
    writeFileSync(join(out, 'held.json'), JSON.stringify(Object.fromEntries(held.map(([a, h]) => [a, [...h]])), null, 1))
    for (const [arm, h] of held) {
        const n = (v: string) => list.filter((_, i) => h.get(i + 1) === v).length
        console.log(`${arm}: of ${list.length} facts ${n('yes')} held, ${n('part')} in part, ${n('no')} not, ${list.length - h.size} not judged; ${arms[arm as keyof typeof arms].length} characters of notes`)
    }
}

async function pointers(): Promise<void> {
    const all = (await openChatFiles()).map(c => pointerUse(c.lines))
    const sum = (k: 'prompts' | 'given' | 'pointers' | 'opened') => all.reduce((n, u) => n + u[k], 0)
    console.log(`${sum('prompts')} prompts in ${all.length} chats; ${sum('given')} were given a past chat, ${sum('pointers')} pointers in all, ${sum('opened')} of them opened`)
}

if (has('replay')) await replay()
else if (has('facts')) await facts()
else if (has('pointers')) await pointers()
else need('--replay, --facts or --pointers')
process.exit(0)
