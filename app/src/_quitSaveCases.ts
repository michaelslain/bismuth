// Cases of quitSave.test.ts.
import './drawing/_dom'
import { expect, mock, test } from 'bun:test'

Object.assign(window, { __TAURI_INTERNALS__: {} })

const said: string[] = []
let ask: (e: { payload: number }) => Promise<void> = async () => {}
let stopped = false
mock.module('@tauri-apps/api/core', () => ({
    invoke: async (command: string, args?: { id: number }) => void said.push(args ? `${command} ${args.id}` : command),
}))
mock.module('@tauri-apps/api/window', () => ({
    getCurrentWindow: () => ({
        listen: async (_: string, hear: typeof ask) => {
            ask = hear
            return () => (stopped = true)
        },
    }),
}))

const { answerQuits } = await import('./quitSave')
const { registerSidecarFlush } = await import('./editorRegistry')

test('the window answers a quit once every save has landed or failed', async () => {
    const stop = await answerQuits()
    expect(said).toEqual(['answers_quits'])

    // what a lost window focus commits is saved too
    let pending = ''
    const onBlur = () => (pending = 'ink')
    window.addEventListener('blur', onBlur)
    const offs = [
        registerSidecarFlush('a.sheet', async () => {
            throw new Error('server gone')
        }),
        registerSidecarFlush('b.draw', async () => {
            await new Promise(r => setTimeout(r, 20))
            said.push(`saved ${pending}`)
        }),
    ]
    await ask({ payload: 7 })
    expect(said.slice(1)).toEqual(['saved ink', 'saved_before_quit 7'])

    for (const off of offs) off()
    window.removeEventListener('blur', onBlur)
    stop()
    expect(stopped).toBe(true)
})
