import { describe, expect, test } from 'bun:test'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import type { RunView } from '../../../core/src/daemonRuns/types'
import activityLine from './activityLine'
import {
    changeWord,
    changedHeadline,
    closedFiles,
    filesLabel,
    leftLine,
    notRecordedLine,
    partlyRecordedLine,
    putBackMessage,
    redoMessage,
    runBlock,
    runIsLive,
    splitPath,
} from './runChangesText'

const ev = (over: Partial<ActivityEvent>): ActivityEvent => ({
    ts: '2026-12-01T10:00:00.000Z',
    kind: 'cron',
    name: 'weekly-notes',
    event: 'finished',
    run: 'r1',
    ...over,
})

const view = (over: Partial<RunView> = {}): RunView => ({
    id: 'r1',
    kind: 'cron',
    name: 'weekly-notes',
    startedAt: '2026-12-01T10:00:00.000Z',
    endedAt: '2026-12-01T10:01:00.000Z',
    files: [],
    others: [],
    ...over,
})

describe('words', () => {
    test('file counts', () => {
        expect(filesLabel(1)).toBe('1 file')
        expect(filesLabel(4)).toBe('4 files')
        expect(changedHeadline(4)).toBe('4 files changed')
        expect(changedHeadline(1)).toBe('1 file changed')
        expect(changedHeadline(0)).toBe('no files changed')
    })
    test('closed cell only for a finished run that changed files', () => {
        expect(closedFiles(ev({ files: 4 }))).toBe('4 files')
        expect(closedFiles(ev({ files: 1 }))).toBe('1 file')
        expect(closedFiles(ev({ files: 0 }))).toBeNull()
        expect(closedFiles(ev({}))).toBeNull()
        expect(closedFiles(ev({ files: 3, run: undefined }))).toBeNull()
        expect(closedFiles(ev({ files: 3, event: 'started' }))).toBeNull()
    })
    test('change word and path split', () => {
        expect(changeWord('added')).toBe('new')
        expect(changeWord('deleted')).toBe('deleted')
        expect(changeWord('edited')).toBeNull()
        expect(splitPath('notes/a/plan.md')).toEqual({ dir: 'notes/a/', name: 'plan.md' })
        expect(splitPath('plan.md')).toEqual({ dir: '', name: 'plan.md' })
    })
    test('left lines name the reason', () => {
        expect(leftLine({ path: 'plan.md', reason: 'conflict' })).toBe(
            'left as it is // you edited the same lines since',
        )
        expect(leftLine({ path: 'a.md', reason: 'edited' })).toBe(
            'left as it is // you edited it since',
        )
        expect(leftLine({ path: 'a.md', reason: 'moved' })).toBe(
            'left as it is // you moved or deleted it since',
        )
        expect(leftLine({ path: 'a.md', reason: 'exists' })).toBe(
            'left as it is // there is a file there now',
        )
        expect(leftLine({ path: 'a.md', reason: 'unreadable' })).toBe(
            'left as it is // it could not be read',
        )
    })
    test('toast texts', () => {
        expect(putBackMessage(4, 0)).toBe('put back 4 files')
        expect(putBackMessage(4, 1)).toBe('put back 3 of 4 files')
        expect(putBackMessage(1, 0)).toBe('put back 1 file')
        expect(redoMessage(4, 0)).toBe('brought back 4 files')
        expect(redoMessage(4, 2)).toBe('brought back 2 of 4 files')
    })
})

describe('runIsLive', () => {
    const started = ev({ event: 'started', ts: '2026-12-01T10:00:00.000Z' })
    test('alone it is live', () => {
        expect(runIsLive([started], started)).toBe(true)
    })
    test('a later event of the same job ends it', () => {
        const next = ev({ event: 'started', ts: '2026-12-01T11:00:00.000Z', run: 'r2' })
        expect(runIsLive([next, started], started)).toBe(false)
    })
    test('a later daemon restart ends it', () => {
        const boot = { ts: '2026-12-01T10:30:00.000Z', kind: 'daemon', name: '', event: 'brain-started' }
        expect(runIsLive([boot, started], started)).toBe(false)
    })
    test('another job or an earlier event does not', () => {
        const other = ev({ name: 'other', event: 'finished', ts: '2026-12-01T10:05:00.000Z' })
        const older = ev({ ts: '2026-12-01T09:00:00.000Z' })
        expect(runIsLive([other, started, older], started)).toBe(true)
    })
    test('a finished row is never live', () => {
        expect(runIsLive([ev({})], ev({}))).toBe(false)
    })
})

describe('runBlock', () => {
    test('no run or no record: nothing', () => {
        expect(runBlock(ev({ run: undefined }), view())).toBe('none')
        expect(runBlock(ev({}), null)).toBe('none')
    })
    test('finished row: one line while loading, then the block', () => {
        expect(runBlock(ev({}), undefined)).toBe('loading')
        expect(runBlock(ev({}), view())).toBe('block')
    })
    test('started row: the block only while the run has no end', () => {
        const s = ev({ event: 'started' })
        expect(runBlock(s, undefined)).toBe('none')
        expect(runBlock(s, view())).toBe('none')
        expect(runBlock(s, view({ endedAt: undefined }))).toBe('block')
    })
})

describe('activityLine notes a page or button run', () => {
    const at = new Date('2026-12-01T12:00:00.000Z')
    test('a cron says nothing; a page and a button say where they came from', () => {
        expect(activityLine(ev({ event: 'started' }), at).note).toBeNull()
        const page = activityLine(ev({ kind: 'page', name: 'reply-drafts', event: 'started' }), at)
        expect(page.who).toBe('reply-drafts')
        expect(page.what).toBe('started')
        expect(page.note).toBe('inbox page')
        expect(activityLine(ev({ kind: 'button', name: 'tidy', event: 'started' }), at).note).toBe(
            'button',
        )
    })
})

describe('a run that could not be recorded', () => {
    const file: RunView['files'][number] = {
        area: 'vault',
        path: 'a.md',
        change: 'edited',
        added: 1,
        removed: 0,
        binary: false,
        truncated: false,
        hunks: [],
    }
    test('no files: one line instead of the block', () => {
        const v = view({ unrecorded: 'failed' })
        expect(notRecordedLine(v)).toBe('the changes of this run could not be recorded')
        expect(partlyRecordedLine(v)).toBeNull()
    })
    test('with files: the block is drawn and one muted line follows it', () => {
        const v = view({ unrecorded: 'failed', files: [file] })
        expect(notRecordedLine(v)).toBeNull()
        expect(partlyRecordedLine(v)).toBe('some changes could not be recorded')
    })
    test('no-repo is unchanged, and a clean run has neither line', () => {
        expect(notRecordedLine(view({ unrecorded: 'no-repo' }))).toBe(
            'changes were not recorded // turn on backups in settings',
        )
        expect(partlyRecordedLine(view({ unrecorded: 'no-repo' }))).toBeNull()
        expect(notRecordedLine(view())).toBeNull()
        expect(partlyRecordedLine(view())).toBeNull()
    })
})
