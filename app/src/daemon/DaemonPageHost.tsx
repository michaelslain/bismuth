// app/src/daemon/DaemonPageHost.tsx
// The daemon page's container (routed by PaneContent for DAEMON_TAB). It owns everything
// DaemonPage/DaemonHub deliberately do not: polling the snapshot + activity log, reading the
// shared inbox store App already polls, deriving the face's mood/caption, wiring every section's
// callbacks to `api` with a toast on failure, and looking up the daemon's chat session (if any)
// to hand DaemonHub as its `chat` slot.
//
// The chat is GESTURE-ARMED (daemon/daemonChatArming.ts): until a trusted pointerdown/focusin
// lands on the composer, `chatSession(DAEMON_CHAT_ID)` is undefined and DaemonChat renders its
// pre-arm composer with no session — so opening this page (which app control may do) never
// spawns a `claude` session by itself.
//
// Polls run only while mounted AND the daemon is enabled; a tick that lands while the document is
// hidden is skipped, and coming back into view refetches at once. All timers clear on cleanup.
import {
    batch,
    createEffect,
    createMemo,
    untrack,
    createSignal,
    on,
    onCleanup,
    Match,
    Switch,
} from 'solid-js'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import { api } from '../api'
import { settings } from '../settings'
import { daemonName } from './daemonIdentityLogic'
import {
    anyWorking,
    dueCount,
    inboxPages,
    refreshDaemonPages,
} from './daemonInboxApi'
import { chatBusy, chatComposing, chatSpeaking } from '../chat/chatActivity'
import { DAEMON_CHAT_ID } from '../tabIds'
import { chatSession, moveChatSession } from '../chat/chatSessions'
import {
    armDaemonChat,
    armDaemonChatForDrop,
    disarmDaemonChat,
} from './daemonChatArm'
import { createChatDropTarget } from '../chat/createChatDropTarget'
import DropCue from '../ui/DropCue'
import styles from './DaemonPageHost.module.css'
import { pushUndoToast } from '../undoToast'
import { pushFailureToast, pushToast } from '../ui/toastStore'
import { copyText } from '../ui/copyText'
import DaemonChat from './DaemonChat'
import DaemonOverview, {
    type DaemonOverviewProps,
    type DaemonSectionKey,
} from './DaemonOverview'
import DaemonTakeover from './DaemonTakeover'
import DaemonInbox from './DaemonInbox'
import DaemonCrons from './DaemonCrons'
import DaemonProcesses from './DaemonProcesses'
import DaemonLog from './DaemonLog'
import { createDaemonRunStore } from './daemonRunStore'
import { openTemplates } from '../templates/templatesTab'
import {
    dueSorted,
    failedSorted,
    scheduledSorted,
    resolvedSorted,
} from './daemonInboxLogic'
import { cronNeedsAttention, processNeedsAttention } from './daemonAttention'
import { deriveMood } from './daemonFaceModel'
import { barReadouts, faceCaption, hasRecentFailure } from './daemonPageModel'
import {
    daemonSnapshot,
    daemonSnapshotLoaded,
    refreshDaemonSnapshot,
} from './daemonSnapshotStore'
import { reuseEqual } from './snapshotEquality'
import DaemonPage from './DaemonPage'
import type { NoteCandidate } from '../editor/wikilink'
import type { MemoryCandidate } from '../../../core/src/memoryRef'

export type DaemonPageHostProps = {
    onOpen: (path: string) => void
    noteNames: () => NoteCandidate[]
    memoryNames: () => MemoryCandidate[]
    tagNames: () => string[]
}

const SNAPSHOT_POLL_MS = 4000
const LOGS_POLL_MS = 5000
const LOG_LIMIT = 60
/** The opened log section shows up to this many events. */
const FULL_LOG_LIMIT = 500

const isHidden = () => document.visibilityState === 'hidden'

function DaemonPageHost(props: DaemonPageHostProps) {
    // The snapshot is the shared store the status bar also reads — one source, one status.
    const snapshot = daemonSnapshot
    const loaded = daemonSnapshotLoaded
    const [events, setEvents] = createSignal<ActivityEvent[]>([])
    const [fullEvents, setFullEvents] = createSignal<ActivityEvent[] | null>(
        null,
    )
    const [opened, setOpened] = createSignal<DaemonSectionKey | null>(null)
    // The cron/service name the log is narrowed to — shared by the box and the opened log.
    const [now, setNow] = createSignal(Date.now())
    const enabled = () => settings.daemon.enabled
    const session = () => chatSession(DAEMON_CHAT_ID)
    const conversing = () => (session()?.transcript.length ?? 0) > 0

    // One run source for the box's log and the opened log, so a put back shows in both. A live
    // run's view reloads with the log poll.
    const runs = createDaemonRunStore({
        api,
        toastUndo: pushUndoToast,
        toast: msg => void pushToast(msg),
        toastFail: pushFailureToast,
    })

    // Best-effort: a failed poll keeps the last good data on screen rather than blanking it.
    const fetchSnapshot = async () => {
        await refreshDaemonSnapshot()
        setNow(Date.now())
    }
    // The poll serves both the box (60) and an opened log (FULL_LOG_LIMIT), so an opened log stays
    // live; closing it clears the full list so a reopen never shows the previous open's events.
    const fetchLogs = async () => {
        const full = untrack(opened) === 'log'
        try {
            const ev = await api.daemonLogs({
                limit: full ? FULL_LOG_LIMIT : LOG_LIMIT,
            })
            setEvents(prev =>
                reuseEqual(prev, full ? ev.slice(0, LOG_LIMIT) : ev),
            )
            if (full) setFullEvents(prev => reuseEqual(prev ?? [], ev))
            runs.refreshLive()
        } catch {
            /* keep the previous log */
        }
    }
    createEffect(
        on(opened, k => (k === 'log' ? void fetchLogs() : setFullEvents(null))),
    )
    // A log row's `[ copy path ]` copies the ABSOLUTE path, so it pastes into any chat or terminal.
    const onCopyLogPath = async (path: string) => {
        const vault = await api
            .terminalInfo()
            .then(i => i.vault.replace(/\/+$/, ''))
            .catch(() => '')
        copyText(vault ? `${vault}/${path}` : path, {
            ok: 'Copied path',
            fail: "Couldn't copy path",
        })
    }
    // Immediate, with an undo toast that writes the removed line back (every delete in the app).
    const onDeleteLogEntry = async (e: ActivityEvent): Promise<void> => {
        try {
            const line = await api.deleteDaemonLogEntry(e)
            if (e.file)
                pushUndoToast(
                    `deleted log entry: ${e.name || e.kind}`,
                    async () => {
                        await api.restoreDaemonLogEntry(e.file!, line)
                        await fetchLogs()
                    },
                )
        } catch (err) {
            pushFailureToast((err as Error).message || "couldn't delete the log entry", err)
        }
        await fetchLogs()
    }

    createEffect(() => {
        if (!enabled()) return
        void fetchSnapshot()
        void fetchLogs()
        const snap = setInterval(() => {
            if (!isHidden()) void fetchSnapshot()
        }, SNAPSHOT_POLL_MS)
        const logs = setInterval(() => {
            if (!isHidden()) void fetchLogs()
        }, LOGS_POLL_MS)
        const onVisible = () => {
            if (isHidden()) return
            void fetchSnapshot()
            void fetchLogs()
        }
        document.addEventListener('visibilitychange', onVisible)
        onCleanup(() => {
            clearInterval(snap)
            clearInterval(logs)
            document.removeEventListener('visibilitychange', onVisible)
        })
    })

    const onChanged = () => {
        void fetchSnapshot()
        void refreshDaemonPages()
    }

    const mood = createMemo(() => {
        const snap = snapshot()
        return deriveMood({
            enabled: enabled(),
            running: snap.daemon.running,
            cronsRunning: snap.crons.filter(c => c.running).length,
            recentFailure: hasRecentFailure(snap.crons, now()),
            inboxDue: dueCount(),
            inboxWorking: anyWorking(),
            chatBusy: chatBusy(DAEMON_CHAT_ID),
            composing: chatComposing(DAEMON_CHAT_ID),
            chatSpeaking: chatSpeaking(DAEMON_CHAT_ID),
        })
    })

    // A trusted press or focus on the composer arms the inline hub chat (App's chatContents memo
    // picks up the armed id and retains a session; chatSession(DAEMON_CHAT_ID) then stops being
    // undefined). The gesture lands on the composer itself, so no placeholder-to-real-composer
    // swap and no separate focus request — the composer that was just pressed/focused already has
    // focus.
    const onGesture = (e: PointerEvent | FocusEvent) => {
        armDaemonChat(e)
    }

    // the `↗` open-in-chat icon: the LIVE session moves to its own chat tab (chatSessions.ts
    // `moveChatSession`) — socket and all, so a reply still streaming keeps streaming there — and
    // the page goes back to rest: disarmed, so the next message here starts a new conversation on a
    // fresh backend id. This host can't reach the tab tree, so App opens the tab on
    // `bismuth-open-chat`. One `batch`: the retaining effect sees the new tab and the disarm
    // together, so it neither disposes the moved session nor spawns a new daemon one in between.
    const onOpenInChat = () => {
        const chatId = crypto.randomUUID()
        batch(() => {
            if (!moveChatSession(DAEMON_CHAT_ID, chatId)) return
            window.dispatchEvent(
                new CustomEvent('bismuth-open-chat', { detail: { chatId } }),
            )
            disarmDaemonChat()
        })
    }

    // The whole page is a drop target for the daemon's chat: a draggable dropped anywhere on it arms
    // the chat (the drop is the gesture) and lands in its composer once the session is up.
    let host: HTMLDivElement | undefined
    const drop = createChatDropTarget(
        () => DAEMON_CHAT_ID,
        () => (enabled() ? host : undefined),
        { beforeDrop: armDaemonChatForDrop },
    )

    const status = () =>
        enabled() && !loaded()
            ? 'waking // reading the daemon'
            : faceCaption(snapshot(), mood(), now(), enabled(), anyWorking())

    // ── Section callbacks: every one wired to `api`, each swallowing after its toast — matching
    // the rows' own commit helpers, which have no catch of their own to feed. There is no create:
    // crons and services are created by asking the daemon in chat (it writes the definition via
    // `bismuth daemon cron|process create`, the user approving the call), never from the page. ──
    const onRunCron = async (name: string) => {
        try {
            await api.runCron(name)
            await fetchSnapshot()
        } catch (e) {
            pushFailureToast((e as Error).message || "couldn't run the cron", e)
        }
    }
    const onToggleCron = async (name: string, on: boolean) => {
        try {
            await api.setCronEnabled(name, on)
            await fetchSnapshot()
        } catch (e) {
            pushFailureToast((e as Error).message || "couldn't update the cron", e)
        }
    }
    const onDeleteCron = async (name: string): Promise<void> => {
        try {
            await api.deleteCron(name)
            await fetchSnapshot()
        } catch (e) {
            pushFailureToast((e as Error).message || "couldn't delete the cron", e)
        }
    }
    const onToggleProcess = async (name: string, on: boolean) => {
        try {
            await api.setProcessEnabled(name, on)
            await fetchSnapshot()
        } catch (e) {
            pushFailureToast((e as Error).message || "couldn't update the service", e)
        }
    }
    const onDeleteProcess = async (name: string): Promise<void> => {
        try {
            await api.deleteProcess(name)
            await fetchSnapshot()
        } catch (e) {
            pushFailureToast((e as Error).message || "couldn't delete the service", e)
        }
    }
    const onBrowseTemplates = () => openTemplates('crons', props.onOpen)
    const onEditIdentity = () => props.onOpen('.daemon/identity.md')

    // What DaemonOverview needs to size each section's dynamic row limit — attention floors it
    // never cuts into, plus the inbox's own trailing "N resolved" line, which costs a row
    // of height too when it's rendered.
    const rows = (): DaemonOverviewProps['rows'] => {
        const pages = inboxPages()
        const now = Date.now()
        const due = dueSorted(pages, now).length
        const failed = failedSorted(pages).length
        const scheduled = scheduledSorted(pages, now).length
        const resolved = resolvedSorted(pages).length
        const snap = snapshot()
        return {
            inbox: {
                total: due + failed + scheduled,
                attention: due + failed,
                extraLines: resolved > 0 ? 1 : 0,
            },
            crons: {
                total: snap.crons.length,
                attention: snap.crons.filter(c =>
                    cronNeedsAttention(c, snap.daemon.running),
                ).length,
                // the `[browse templates]` line
                extraLines: 1,
            },
            services: {
                total: snap.processes.length,
                attention: snap.processes.filter(p =>
                    processNeedsAttention(p, snap.daemon.running),
                ).length,
            },
            log: { total: events().length, attention: 0 },
        }
    }

    const close = () => setOpened(null)
    const pagesOpenCount = () => {
        const pages = inboxPages()
        const t = Date.now()
        return (
            dueSorted(pages, t).length +
            failedSorted(pages).length +
            scheduledSorted(pages, t).length
        )
    }

    // The section the opened view renders: the open one, else the last one opened, so DaemonPage's
    // shrink-back animation still has the section's content after `opened` clears.
    const lastOpened = createMemo<DaemonSectionKey | null>(
        prev => opened() ?? prev,
        null,
    )
    const openedView = () => (
        <Switch>
            <Match when={lastOpened() === 'inbox'}>
                <DaemonTakeover
                    title="inbox"
                    count={pagesOpenCount()}
                    onClose={close}
                >
                    <DaemonInbox
                        variant="full"
                        pages={inboxPages()}
                        onOpen={props.onOpen}
                        onChanged={onChanged}
                    />
                </DaemonTakeover>
            </Match>
            <Match when={lastOpened() === 'crons'}>
                <DaemonTakeover
                    title="crons"
                    count={snapshot().crons.length}
                    onClose={close}
                >
                    <DaemonCrons
                        variant="full"
                        crons={snapshot().crons}
                        daemonRunning={snapshot().daemon.running}
                        onOpen={props.onOpen}
                        onRun={name => void onRunCron(name)}
                        onToggle={(name, on) => void onToggleCron(name, on)}
                        onDelete={onDeleteCron}
                        onBrowseTemplates={onBrowseTemplates}
                    />
                </DaemonTakeover>
            </Match>
            <Match when={lastOpened() === 'services'}>
                <DaemonTakeover
                    title="services"
                    count={snapshot().processes.length}
                    onClose={close}
                >
                    <DaemonProcesses
                        variant="full"
                        processes={snapshot().processes}
                        daemonRunning={snapshot().daemon.running}
                        onOpen={props.onOpen}
                        onToggle={(name, on) => void onToggleProcess(name, on)}
                        onDelete={onDeleteProcess}
                    />
                </DaemonTakeover>
            </Match>
            <Match when={lastOpened() === 'log'}>
                <DaemonTakeover title="log" onClose={close}>
                    <DaemonLog
                        variant="full"
                        events={fullEvents() ?? events()}
                        runs={runs}
                        onOpen={props.onOpen}
                        onCopyPath={path => void onCopyLogPath(path)}
                        onDelete={onDeleteLogEntry}
                    />
                </DaemonTakeover>
            </Match>
        </Switch>
    )

    return (
        <div
            class={`full ${styles.host}`}
            ref={host}
            onDragOver={e => enabled() && drop.onDragOver(e)}
            onDragLeave={drop.onDragLeave}
            onDrop={e => enabled() && drop.onDrop(e)}
        >
            <DropCue active={drop.dragActive()} />
            <DaemonPage
                name={daemonName()}
                blurb={snapshot().identity.blurb}
                enabled={enabled()}
                mood={mood()}
                loading={enabled() && !loaded()}
                readouts={barReadouts(status())}
                overview={
                    <DaemonOverview
                        rows={rows()}
                        inbox={limit => (
                            <DaemonInbox
                                pages={inboxPages()}
                                limit={limit()}
                                onOpen={props.onOpen}
                                onChanged={onChanged}
                                onOpenSection={() => setOpened('inbox')}
                            />
                        )}
                        crons={limit => (
                            <DaemonCrons
                                crons={snapshot().crons}
                                daemonRunning={snapshot().daemon.running}
                                limit={limit()}
                                onOpen={props.onOpen}
                                onRun={name => void onRunCron(name)}
                                onToggle={(name, on) =>
                                    void onToggleCron(name, on)
                                }
                                onDelete={onDeleteCron}
                                onBrowseTemplates={onBrowseTemplates}
                                onOpenSection={() => setOpened('crons')}
                            />
                        )}
                        services={limit => (
                            <DaemonProcesses
                                processes={snapshot().processes}
                                daemonRunning={snapshot().daemon.running}
                                limit={limit()}
                                onOpen={props.onOpen}
                                onToggle={(name, on) =>
                                    void onToggleProcess(name, on)
                                }
                                onDelete={onDeleteProcess}
                                onOpenSection={() => setOpened('services')}
                            />
                        )}
                        log={limit => (
                            <DaemonLog
                                events={events()}
                                runs={runs}
                                limit={limit()}
                                onOpenSection={() => setOpened('log')}
                                onOpen={props.onOpen}
                                onCopyPath={path => void onCopyLogPath(path)}
                                onDelete={onDeleteLogEntry}
                            />
                        )}
                    />
                }
                opened={opened()}
                openedView={openedView()}
                conversing={conversing()}
                // Only a conversation fills the region now — chat history opens as a dialog over
                // the page (chat/ChatHistoryModal.tsx), not as a pane inside it.
                chatFills={conversing()}
                chat={
                    <DaemonChat
                        session={session()}
                        name={daemonName()}
                        mood={mood()}
                        onGesture={onGesture}
                        onOpenInChat={onOpenInChat}
                        noteNames={props.noteNames}
                        memoryNames={props.memoryNames}
                        tagNames={props.tagNames}
                    />
                }
                onEditIdentity={onEditIdentity}
            />
        </div>
    )
}

export default DaemonPageHost
