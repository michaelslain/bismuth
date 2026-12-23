// core/test/pdfMergeAi.test.ts — the ai page matcher: contact sheets go to a (fake) backend turn, its
// answer is read and checked, and a stop, a fault or a missing backend ends the match cleanly.
import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { AppError } from '../src/error'
import type { HeadlessTurn } from '../src/chatProviders/headlessTurn'
import { aiMatchPages, readMergeSettings } from '../src/pdfMergeAi'
import { makeVault } from './helpers'
import { pdfOfBars } from './pdfFixtures'

const bars = (n: number, from = 1) => pdfOfBars(Array.from({ length: n }, (_, i) => ({ id: from + i })))
const target = { vault: '/v', provider: 'opencode' }
const installed = () => ['opencode']
const reply = (a: { new: number; old: number | null; changed?: boolean | string }[]) => JSON.stringify(a)

describe('aiMatchPages', () => {
    test('sends old sheets then newer ones with the prompt, reads a fenced answer, leaves no dir behind', async () => {
        const seen: HeadlessTurn[] = []
        let dirExisted = false
        const runTurn = async (t: HeadlessTurn) => {
            seen.push(t)
            dirExisted = existsSync(t.cwd)
            return 'Here you go:\n```json\n' + reply([{ new: 1, old: 3, changed: true }, { new: 2, old: null }, { new: 3, old: 1, changed: false }]) + '\n```'
        }
        const out = await aiMatchPages(await bars(7), await bars(3), { target }, { installed, runTurn })
        expect(out).toEqual([{ old: 2, changed: true }, { old: null, changed: false }, { old: 0, changed: false }])
        expect(seen).toHaveLength(1)
        // 7 old pages are 2 sheets, 3 newer pages 1 sheet
        expect(seen[0]!.images).toHaveLength(3)
        expect(seen[0]!.images!.every(i => i.media_type === 'image/jpeg' && i.data.startsWith('/9j/'))).toBe(true)
        expect(seen[0]!.text).toContain('The first 2 images are the OLD version')
        expect(seen[0]!.text).toContain('the next 1 are the NEWER version')
        expect(dirExisted).toBe(true)
        expect(existsSync(seen[0]!.cwd)).toBe(false)
    })

    test('an unusable answer is asked again with the fault named; a second one is AI_UNREADABLE', async () => {
        const texts: string[] = []
        const runTurn = async (t: HeadlessTurn) => {
            texts.push(t.text)
            return texts.length === 1 ? reply([{ new: 1, old: 1, changed: false }]) : reply([{ new: 1, old: 1, changed: false }, { new: 2, old: null }])
        }
        const out = await aiMatchPages(await bars(2), await bars(2), { target }, { installed, runTurn })
        expect(out.map(a => a.old)).toEqual([0, null])
        expect(texts[1]).toContain('new page 2 has no entry')

        const bad = await aiMatchPages(await bars(2), await bars(2), { target }, { installed, runTurn: async () => 'no idea' }).catch(e => e)
        expect(bad).toBeInstanceOf(AppError)
        expect([bad.code, bad.statusCode, bad.message]).toEqual(['AI_UNREADABLE', 502, 'ai did not give a usable match'])
    })

    test('an old page twice, an old page that does not exist and a new page twice are faults', async () => {
        const faults: string[] = []
        for (const answer of [
            [{ new: 1, old: 1, changed: false }, { new: 2, old: 1, changed: false }],
            [{ new: 1, old: 9 }, { new: 2, old: null }],
            [{ new: 1, old: null }, { new: 1, old: null }, { new: 2, old: null }],
            [{ new: 1, old: 1 }, { new: 2, old: null }],
            [{ new: 1, old: 1, changed: 'yes' }, { new: 2, old: null }],
        ]) {
            let n = 0
            await aiMatchPages(await bars(2), await bars(2), { target }, {
                installed,
                runTurn: async t => {
                    if (n++ === 1) faults.push(t.text.split('could not be used: ')[1]!.split('. Reply')[0]!)
                    return n === 1 ? reply(answer) : reply([{ new: 1, old: null }, { new: 2, old: null }])
                },
            })
        }
        expect(faults).toEqual(['old page 1 is given to two new pages', expect.stringContaining('"old":9'), 'new page 1 has two entries', '"changed" of new page 1 is neither true nor false', '"changed" of new page 1 is neither true nor false'])
    })

    test('words holding a bracket before the array do not hide a good answer', async () => {
        const runTurn = async () => 'I compared [old 1] with it:\n' + reply([{ new: 1, old: 1, changed: false }])
        const out = await aiMatchPages(await bars(1), await bars(1), { target }, { installed, runTurn })
        expect(out).toEqual([{ old: 0, changed: false }])
    })

    test('newer pages past one turn go in further turns with every old sheet, and an old page is not taken twice', async () => {
        // 306 old pages are 51 sheets, leaving room for 9 newer sheets (54 pages) a turn
        const turns: HeadlessTurn[] = []
        const runTurn = async (t: HeadlessTurn) => {
            turns.push(t)
            const first = turns.length === 1 ? 1 : 55
            const last = turns.length === 1 ? 54 : 60
            return reply(Array.from({ length: last - first + 1 }, (_, i) => ({ new: first + i, old: first + i, changed: false })))
        }
        const out = await aiMatchPages(await bars(306), await bars(60), { target }, { installed, runTurn })
        expect(turns.map(t => t.images!.length)).toEqual([60, 52])
        expect(turns[1]!.text).toContain('already matched')
        expect(out.map(a => a.old)).toEqual(Array.from({ length: 60 }, (_, i) => i))
    }, 60_000)

    test('a pdf whose old sheets leave no room is MERGE_TOO_LONG, decided before any page is drawn', async () => {
        let called = false
        const t0 = Date.now()
        const err = await aiMatchPages(await bars(360), await bars(1), { target }, { installed, runTurn: async () => ((called = true), '[]') }).catch(e => e)
        expect([err.code, err.statusCode]).toEqual(['MERGE_TOO_LONG', 400])
        expect(err.message).toContain('too long for ai')
        expect(err.message).toContain('the algorithm can match it')
        expect(called).toBe(false)
        expect(Date.now() - t0).toBeLessThan(5000)
    })

    test('a backend that is missing is AI_UNAVAILABLE before any page is drawn', async () => {
        let opened = false
        const err = await aiMatchPages(await bars(1), await bars(1), { target, stopped: () => ((opened = true), false) }, { installed: () => [], runTurn: async () => '[]' }).catch(e => e)
        expect([err.code, err.statusCode]).toEqual(['AI_UNAVAILABLE', 503])
        expect(opened).toBe(false)
    })

    test('a turn that fails carries the backend message', async () => {
        const err = await aiMatchPages(await bars(1), await bars(1), { target }, { installed, runTurn: async () => { throw new Error('rate limited, try at 5pm') } }).catch(e => e)
        expect([err.code, err.statusCode, err.message]).toEqual(['AI_FAILED', 502, 'rate limited, try at 5pm'])
    })

    test('the errors the turn runner makes are said without a backend name; a backend message passes through', async () => {
        const mk = (code: string, message: string) => async () => { throw Object.assign(new Error(message), { code }) }
        const msg = async (runTurn: () => Promise<string>) => (await aiMatchPages(await bars(1), await bars(1), { target }, { installed, runTurn }).catch(e => e)).message
        expect(await msg(mk('TURN_TIMED_OUT', 'claude turn timed out after 600000 ms'))).toBe('ai took too long to match the pages')
        expect(await msg(mk('TURN_ASKED', 'opencode asked for Bash; transcription allows no tools'))).toBe('ai asked to use a tool, which matching pages does not allow')
        expect(await msg(mk('TURN_FAILED', 'claude failed (7)'))).toBe('ai could not match the pages')
        expect(await msg(mk('OTHER', 'logged out'))).toBe('logged out')
    })

    test('stopping ends the match with MERGE_STOPPED in under a second, in the turn and while drawing', async () => {
        const ctl = new AbortController()
        let sawSignal = false
        const runTurn = (t: HeadlessTurn) =>
            new Promise<string>((_, reject) => {
                sawSignal = !!t.signal
                t.signal?.addEventListener('abort', () => reject(new Error('turn stopped')))
            })
        setTimeout(() => ctl.abort(), 150)
        const pdfs = [await bars(2), await bars(2)] as const
        const t0 = Date.now()
        const err = await aiMatchPages(pdfs[0], pdfs[1], { target, signal: ctl.signal }, { installed, runTurn }).catch(e => e)
        expect(err.code).toBe('MERGE_STOPPED')
        expect(sawSignal).toBe(true)
        expect(Date.now() - t0).toBeLessThan(1000)

        let asked = 0
        const drawing = await aiMatchPages(pdfs[0], pdfs[1], { target, stopped: () => ++asked > 2 }, { installed, runTurn: async () => '[]' }).catch(e => e)
        expect(drawing.code).toBe('MERGE_STOPPED')
    })
})

describe('readMergeSettings', () => {
    test('defaults, a set value, and an unknown method reads as the default', async () => {
        const plain = await readMergeSettings(makeVault({}))
        expect([plain.method, plain.provider, plain.model]).toEqual(['algorithm', 'auto', ''])
        const set = await readMergeSettings(makeVault({ '.settings': 'pdfMerge:\n  method: ai\n  model: m1\nchat:\n  provider: opencode\n' }))
        expect([set.method, set.model, set.chatProvider]).toEqual(['ai', 'm1', 'opencode'])
        expect((await readMergeSettings(makeVault({ '.settings': 'pdfMerge:\n  method: bogus\n' }))).method).toBe('algorithm')
        // no chat.provider set: auto follows the chat provider default, never undefined
        expect(plain.chatProvider).toBe('auto')
    })
})
