// The daemon-inbox execution runtime: fires the ONE approved action for a daemon-authored page
// (core/src/daemonPages.ts writes the page + its dynamic sidecar, .daemon/pages/.state/<slug>.json)
// once the user presses an "approve" button. The trigger drain is sidecarRun.ts, shared with
// buttons.ts; a page fires a one-shot ISOLATED session (never the persistent vault thread, never resumed), and completion is
// written HERE, deterministically, once the session settles — the LLM's own output is never
// trusted as a status signal (core writes "working" before triggering; this module writes
// "done"/"failed" after, never anything else).
import { lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { sendMessage, composeBackendRefusalNote } from './session'
import {
    drainSidecarTriggers,
    readSidecar,
    recoverStranded,
    runSidecarSession,
    writeSidecar,
    INTERRUPTED_NOTE,
    type SidecarRuntimeDeps,
} from './sidecarRun'
import { parseFrontmatter } from '../lib/frontmatter'
import { isOwner } from '../lib/owner'
import type { VaultContext } from '../lib/config.ts'
import { isStrayLink } from '../../../core/src/strayLink.ts'
import { writeTrigger } from '../../../core/src/writeTrigger.ts'
import {
    dropStrayPageState,
    isPageStateAstray,
    listDaemonPages,
    resolvePage,
    type ThreadEntry,
    ONLY_BUTTONS,
} from '../../../core/src/daemonPages.ts'
import { asksByPage } from '../../../core/src/outsideWriteStore.ts'
import { writeFileAtomicSync } from '../../../core/src/atomicWrite.ts'
import {
    buildReplyPrompt,
    exactAction,
    parseDecision,
    replaceBody,
    type ReplyDecision,
} from './pageReply'

/** A page's dynamic sidecar, as written by core/src/daemonPages.ts. Only the fields this
 *  runtime reads/writes are typed here — core's PageState is the richer, canonical shape. */
export interface PageState {
    status: 'pending' | 'working' | 'done' | 'failed' | 'dismissed'
    pressedAction?: string
    pressedAt?: string
    prompt?: string
    model?: string
    timeoutSecs?: number
    daemonNote?: string
    completedAt?: string | null
    reply?: { text: string; at: string; via: 'app' | 'email' }
    thread?: ThreadEntry[]
}

const runningPages = new Set<string>()

const readPageState = async (ctx: VaultContext, slug: string) =>
    isPageStateAstray(ctx.root) ? null : readSidecar<PageState>(ctx.pageStateDir, slug)

const writePageState = async (ctx: VaultContext, slug: string, state: PageState) => {
    // a link that a run left there would have the outcome written over the file it leads to
    dropStrayPageState(ctx.root)
    await writeSidecar(ctx.pageStateDir, slug, state)
}

/** Trim a session's result down to a short sidecar note — the inbox UI shows this at a glance,
 *  not the full transcript. */
function summarize(text: string): string {
    const trimmed = text.trim()
    return trimmed.length > 500 ? trimmed.slice(0, 500) + '…' : trimmed
}

export type PageRuntimeDeps = SidecarRuntimeDeps

/**
 * Run any approved daemon-inbox action pending for one vault. Called immediately after
 * processTriggers in the same 5s trigger loop (see cron.ts's processAllTriggers) — no separate
 * interval.
 */
export async function processPageTriggers(
    ctx: VaultContext,
    deps: PageRuntimeDeps = {},
): Promise<void> {
    await drainSidecarTriggers(
        ctx,
        ctx.pageTriggerDir,
        runningPages,
        deps.owner ?? isOwner,
        slug => preparePage(ctx, slug, deps),
    )
}

/** Whether the page is a link, or its folder one to another place of the vault: the text there is no page's, and may
 *  be a hidden note's. */
const isLinkedPage = (ctx: VaultContext, slug: string) =>
    lstatSync(join(ctx.pagesDir, `${slug}.md`), { throwIfNoEntry: false })?.isSymbolicLink() === true ||
    isStrayLink(ctx.root, `.daemon/pages/${slug}.md`)

/** The run one page's trigger asks for, or undefined when there is nothing to run. */
async function preparePage(
    ctx: VaultContext,
    slug: string,
    deps: PageRuntimeDeps,
): Promise<(() => Promise<void>) | undefined> {
    if (isLinkedPage(ctx, slug)) {
        console.warn(`[pages] "${slug}" is a link to another file and is not run (${ctx.name})`)
        return
    }
    const state = await readPageState(ctx, slug)
    // A plain-language reply (core's replyToPage): read it, then press or ask back.
    if (state?.status === 'working' && state.reply && !state.prompt)
        return () => readReply(ctx, slug, state)
    // Core only drops a trigger after writing status "working" with a resolved prompt: a
    // missing sidecar, a non-"working" status, or a missing prompt means there's nothing
    // approved to run (a stale/duplicate trigger, or the page was already resolved elsewhere).
    if (!state || state.status !== 'working' || !state.prompt) return

    let body: string
    try {
        const raw = await readFile(join(ctx.pagesDir, `${slug}.md`), 'utf-8')
        // This runtime's frontmatter parser is single-line-only and can't handle the page's
        // nested `actions[]`, but core already resolved that into state.prompt, so the body
        // (the user's exact edited draft) is all this needs.
        body = parseFrontmatter(raw).body
    } catch {
        // Page deleted out from under the trigger: nothing left to act on.
        await writePageState(ctx, slug, {
            ...state,
            status: 'failed',
            daemonNote: 'Page was deleted before it could be processed.',
            completedAt: new Date().toISOString(),
        })
        return
    }

    const prompt = `${state.prompt}\n\n---\n${body}`

    // An isolated one-shot session (never the persistent vault thread, never resumed). Completion
    // is written deterministically here, not by the LLM. The reply classifier is not a run.
    return () => {
        console.log(`[pages] Firing approved action for "${slug}" (${ctx.name})`)
        return runSidecarSession(
            ctx,
            {
                kind: 'page',
                name: slug,
                prompt,
                model: state.model,
                timeoutSecs: state.timeoutSecs,
            },
            deps,
            response =>
                writePageState(ctx, slug, {
                    ...state,
                    status: 'done',
                    // composeBackendRefusalNote: when settings.daemon.backend was silently downgraded to
                    // Claude for this run (vault has hidden notes), say so — otherwise the user reads a
                    // normal "Done" note with no idea it ran on a different backend than requested.
                    daemonNote: composeBackendRefusalNote(
                        summarize(response.result),
                        response.backendRefusal,
                    ),
                    completedAt: new Date().toISOString(),
                }),
            err =>
                writePageState(ctx, slug, {
                    ...state,
                    status: 'failed',
                    daemonNote: String(err),
                    completedAt: new Date().toISOString(),
                }),
        )
    }
}

/** Boot pass over pages a dead daemon left `working`: a reply is read again (nothing happens
 *  until it is decided), and an approved action, which may be half done, is marked failed. */
export async function recoverInterruptedPages(
    ctx: VaultContext,
    owner: () => Promise<boolean> = isOwner,
    before?: number,
): Promise<void> {
    if (isPageStateAstray(ctx.root)) return
    await recoverStranded<PageState>(
        ctx,
        { state: ctx.pageStateDir, triggers: ctx.pageTriggerDir },
        runningPages,
        owner,
        async (slug, state) => {
            if (state.reply && !state.prompt)
                return writeTrigger(dirname(ctx.pageTriggerDir), slug)
            await writePageState(ctx, slug, {
                ...state,
                status: 'failed',
                daemonNote: INTERRUPTED_NOTE,
                completedAt: new Date().toISOString(),
            })
        },
        before,
    )
}

/** Retention passed to listDaemonPages: the schema's maximum, so this read never deletes a page
 *  sooner than the user's own daemon.inboxRetentionDays would. */
const LIST_RETENTION_DAYS = 90

/** Ask the model to classify a reply; returns its raw text. Injected so tests run without it. */
export type ReplyClassifier = (prompt: string, ctx: VaultContext) => Promise<string>

const classifyWithDaemon: ReplyClassifier = async (prompt, ctx) =>
    (await sendMessage(prompt, ctx, { newSession: true, model: 'sonnet', timeoutSecs: 120 }))
        .result

/**
 * Turn a reply into a press or a question (pageReply.ts decides; this writes). The page goes back
 * to `pending` first, keeping its thread, because resolvePage refuses a `working` page; a press
 * then drops the action's trigger, which the next poll runs like any click.
 */
export async function readReply(
    ctx: VaultContext,
    slug: string,
    state: PageState,
    classify: ReplyClassifier = classifyWithDaemon,
): Promise<void> {
    const reply = state.reply!
    const thread = state.thread ?? []
    const page = listDaemonPages(ctx.root, LIST_RETENTION_DAYS).find(
        p => p.slug === slug,
    )
    if (!page) {
        await writePageState(ctx, slug, {
            ...state,
            reply: undefined,
            status: 'failed',
            daemonNote: 'Page was deleted before its reply could be read.',
            completedAt: new Date().toISOString(),
        })
        return
    }

    let decision: ReplyDecision
    const exact = exactAction(page.actions, reply.text)
    // a write outside the vault is answered by the person's own press alone, a no as much as a yes
    if (asksByPage(ctx.root).has(slug)) decision = { kind: 'ask', question: ONLY_BUTTONS }
    else if (exact) decision = { kind: 'press', actionId: exact.id, draft: null }
    else {
        try {
            decision = parseDecision(
                await classify(buildReplyPrompt({ ...page, thread }, reply.text), ctx),
                page.actions,
            )
        } catch (err) {
            decision = {
                kind: 'ask',
                question: `I couldn't read your reply (${String(err).slice(0, 120)}). Reply again or press a button.`,
            }
        }
    }

    if (decision.kind === 'ask') {
        await writePageState(ctx, slug, {
            status: 'pending',
            thread: [
                ...thread,
                { from: 'daemon', text: decision.question, at: new Date().toISOString() },
            ],
        })
        console.log(`[pages] "${slug}": asked about the reply (${ctx.name})`)
        return
    }

    if (decision.draft !== null) {
        const file = join(ctx.root, page.path)
        writeFileAtomicSync(
            file,
            replaceBody(await readFile(file, 'utf-8'), decision.draft),
        )
    }
    await writePageState(ctx, slug, { status: 'pending', thread })
    resolvePage(ctx.root, page.path, decision.actionId)
    console.log(
        `[pages] "${slug}": reply read as ${decision.actionId}${decision.draft !== null ? ' with a new draft' : ''} (${ctx.name})`,
    )
}
