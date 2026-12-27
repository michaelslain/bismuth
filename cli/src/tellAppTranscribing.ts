// A `bismuth transcribe` runs in its own process, so the app cannot see it. While it runs it tells the app
// open on the same vault how far it is, and the app lists it among what is running
// (core/src/terminalTranscriptions.ts). Silent when no app runs there: the run never waits on one.
import { randomUUID } from 'node:crypto'
import { fileIdOf } from '../../core/src/fileId'
import { resolveRunRegistryBase } from '../../core/src/runRegistry'
import { TERMINAL_BEAT_MS } from '../../core/src/terminalTranscriptions'
import type { TerminalTranscriptionReport, TranscribePageState } from '../../core/src/transcribeJobTypes'
import { tryCall } from './http'
import { tabPath } from './tellAppMoved'

const TIMEOUT_MS = 1500

export type AppTranscribing = {
    /** An app is open on this vault, asked once at the start. */
    appOpen: boolean
    page: (p: TranscribePageState) => void
    /** Take the run off the app's list. Resolves once the app has been told. */
    end: () => Promise<void>
}

export function tellAppTranscribing(vault: string, file: string): AppTranscribing {
    const rel = tabPath(vault, file)
    const pages = new Map<number, TranscribePageState>()
    const about: Omit<TerminalTranscriptionReport, 'pages'> = {
        run: randomUUID(),
        pid: process.pid,
        file: rel,
        fileId: fileIdOf(vault, rel),
        startedAt: Date.now(),
    }
    // One report at a time, and the last one waiting says everything the ones before it would have.
    let sending: Promise<void> | undefined
    let waiting = false
    const send = (ended?: true): Promise<void> => {
        // looked up each time: the app may open, close or restart while the run goes on
        const base = resolveRunRegistryBase(vault)
        if (!base) return Promise.resolve()
        const report: TerminalTranscriptionReport = { ...about, pages: [...pages.values()], ...(ended ? { ended } : {}) }
        return tryCall(base, 'POST', '/transcribe/running', report, TIMEOUT_MS).then(() => {})
    }
    const tell = () => {
        if (sending) {
            waiting = true
            return
        }
        sending = send().finally(() => {
            sending = undefined
            if (!waiting) return
            waiting = false
            tell()
        })
    }
    tell()
    const beat = setInterval(tell, TERMINAL_BEAT_MS)
    beat.unref()
    return {
        appOpen: resolveRunRegistryBase(vault) !== undefined,
        page: p => {
            pages.set(p.page, { page: p.page, status: p.status })
            tell()
        },
        end: async () => {
            clearInterval(beat)
            while (sending) {
                waiting = false
                await sending
            }
            await send(true)
        },
    }
}
