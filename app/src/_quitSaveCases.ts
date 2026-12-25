// Cases of quitSave.test.ts.
import './drawing/_dom'
import { expect, mock, test } from 'bun:test'

Object.assign(window, { __TAURI_INTERNALS__: {} })

const said: string[] = []
type Ask = { id: number; closing: boolean }
let ask: (e: { payload: Ask }) => Promise<void> = async () => {}
let stays = () => {}
let stopped = false
mock.module('@tauri-apps/api/core', () => ({
    invoke: async (command: string, args?: { id: number; go: boolean }) =>
        void said.push(args ? `${command} ${args.id} ${args.go ? 'go' : 'stay'}` : command),
}))
mock.module('@tauri-apps/api/window', () => ({
    getCurrentWindow: () => ({
        listen: async (event: string, hear: typeof ask) => {
            if (event === 'stays-open') stays = hear as unknown as () => void
            else ask = hear
            return () => (stopped = true)
        },
    }),
}))

const { answerQuits, mayLeave, saveEverything } = await import('./quitSave')
const { flushSidecarsAtOrUnder, registerSidecarFlush, registerLastSave, NotSaved } = await import('./editorRegistry')
const { dismissToast, toasts } = await import('./ui/toastStore')
const { trackWrite, writeLost } = await import('./writesUnderWay')

const shown = () => toasts().map(t => t.message)
const full = async () => {
    throw new Error('disk full')
}

test('the window answers a quit once every save has landed', async () => {
    const stop = await answerQuits()
    expect(said).toEqual(['answers_quits'])

    let heard = 0
    window.addEventListener('bismuth-stays-open', () => heard++, { once: true })
    stays()
    expect(heard).toBe(1)

    // what a lost window focus commits is saved too
    let pending = ''
    const onBlur = () => (pending = 'ink')
    window.addEventListener('blur', onBlur)
    const off = registerSidecarFlush('b.draw', async () => {
        await new Promise(r => setTimeout(r, 20))
        said.push(`saved ${pending}`)
    })
    await ask({ payload: { id: 7, closing: false } })
    expect(said.slice(1)).toEqual(['saved ink', 'saved_before_quit 7 go'])
    expect(shown()).toEqual([])

    off()
    window.removeEventListener('blur', onBlur)
    stop()
    expect(stopped).toBe(true)
})

test('what cannot be saved keeps the window once, says what, and the next quit goes', async () => {
    await answerQuits()
    said.length = 0
    let saved = 0
    const offs = [
        registerSidecarFlush('money/Budget.sheet', full),
        registerSidecarFlush('b.draw', async () => void saved++),
        registerLastSave(async () => {
            throw new NotSaved(['scan.pdf'])
        }),
    ]
    await ask({ payload: { id: 1, closing: true } })
    expect(shown()).toEqual(["Couldn't save Budget.sheet, scan.pdf. Close again to leave without them."])
    expect(saved).toBe(1)
    await ask({ payload: { id: 2, closing: true } })
    expect(said.filter(s => s.startsWith('saved_'))).toEqual(['saved_before_quit 1 stay', 'saved_before_quit 2 go'])
    for (const off of offs) off()
})

test('a warning closed, or followed by a save that lands, is given again for the next failure', async () => {
    let off = registerSidecarFlush('a.sheet', full)
    for (const t of toasts()) dismissToast(t.id)
    expect(await mayLeave()).toBe(false)
    for (const t of toasts()) dismissToast(t.id)
    expect(await mayLeave()).toBe(false)
    off()
    expect(await mayLeave()).toBe(true)
    expect(shown()).toEqual([])
    off = registerSidecarFlush('a.sheet', full)
    expect(await mayLeave()).toBe(false)
    off()
    await mayLeave()
})

test('a second quit does not leave without an edit the warning did not name', async () => {
    const off = registerSidecarFlush('a.sheet', full)
    expect(await mayLeave()).toBe(false)
    const offToo = registerSidecarFlush('b.sheet', full)
    expect(await mayLeave()).toBe(false)
    expect(shown()).toEqual(["Couldn't save a.sheet, b.sheet. Quit again to leave without them."])
    expect(await mayLeave()).toBe(true)
    off()
    offToo()
    await mayLeave()
    expect(shown()).toEqual([])
})

test('a second quit does not leave without a value typed since the warning', async () => {
    const typed = document.body.appendChild(document.createElement('input'))
    typed.setAttribute('data-value-field', '')
    typed.addEventListener('blur', () => void trackWrite(full().catch(() => writeLost())))
    const type = () => ((typed.value = 'x'), typed.focus())
    const off = registerSidecarFlush('a.sheet', full)
    expect(await mayLeave()).toBe(false)
    type()
    expect(await mayLeave()).toBe(false)
    expect(shown()).toEqual(["Couldn't save a.sheet and another edit. Quit again to leave without them."])
    type()
    expect(await mayLeave()).toBe(false)
    expect(await mayLeave()).toBe(true)
    off()
    typed.remove()
    await mayLeave()
})

test('every file a flush could not save is named', async () => {
    const off = registerLastSave(async () => {
        throw new NotSaved(['a.draw', 'b.draw'])
    })
    expect(await saveEverything()).toEqual(['a.draw', 'b.draw'])
    off()
})

test('a move waits for the other saves when one fails', async () => {
    let landed = false
    const offA = registerSidecarFlush('dir/a.sheet', full)
    const offB = registerSidecarFlush('dir/b.sheet', async () => {
        await new Promise(r => setTimeout(r, 20))
        landed = true
    })
    await expect(flushSidecarsAtOrUnder('dir')).rejects.toThrow('disk full')
    expect(landed).toBe(true)
    offA()
    offB()
})

test('two asks at once are one: neither takes the other for the second', async () => {
    const off = registerSidecarFlush('a.sheet', full)
    expect(await Promise.all([mayLeave('Close'), mayLeave()])).toEqual([false, false])
    off()
    await mayLeave()
    expect(shown()).toEqual([])
})

test('a save that never answers counts as not saved, before the shell stops waiting', async () => {
    const off = registerSidecarFlush('slow.sheet', () => new Promise<void>(() => {}))
    const from = Date.now()
    expect(await saveEverything()).toEqual(['slow.sheet'])
    expect(Date.now() - from).toBeLessThan(3000)
    off()
})

test('a typed value whose write fails is not saved', async () => {
    const typed = document.body.appendChild(document.createElement('input'))
    typed.setAttribute('data-value-field', '')
    typed.value = 'x'
    typed.addEventListener('blur', () => void trackWrite(full().catch(() => writeLost())))
    typed.focus()
    expect(await saveEverything()).toEqual([''])
    expect(await saveEverything()).toEqual([])
    typed.remove()
})
