// Child process of kanbanCardRetry.test.ts: mounts the real KanbanCard, picks a value whose write
// fails, picks it again, and prints what was written and what the card face showed.
import { settle, host } from './_solidDom'
import type { Row } from '../../../core/src/bases/types'

const { createComponent, createSignal } = await import('solid-js')
const { render } = await import('solid-js/web')
const { setTransport } = await import('../api')
const { fakeTransport } = await import('../ui/_fakeTransport')
const { KanbanCard } = await import('./KanbanCard')
const { sampleBaseConfig, SAMPLE_ROWS } = await import('../ui/_baseFixtures')

setTransport(fakeTransport({}))

const writes: unknown[] = []
const [row, setRow] = createSignal<Row>({ ...SAMPLE_ROWS[1]!, note: { ...SAMPLE_ROWS[1]!.note, priority: 2 } })
const el = host()
render(
    () =>
        createComponent(KanbanCard, {
            get row() {
                return row()
            },
            titleCol: 'file.name',
            metaCols: ['priority'],
            config: sampleBaseConfig(),
            editable: true,
            onEditingChange() {},
            onRename: async () => undefined,
            onSetMeta: async (id: string, value: unknown) => {
                writes.push(value)
                if (writes.length === 1) return false
                setRow(r => ({ ...r, note: { ...r.note, [id]: value } }))
                return true
            },
            onDelete() {},
            siblingValues: () => [],
        }),
    el,
)

const face = el.querySelector<HTMLElement>('[data-kbface]')!
const shown = () => face.querySelector('[data-edit-target="priority"]')!.textContent!.replace(/\D/g, '')
/** Open the card's dialog, type 7 as the priority and close it. */
const pick = async () => {
    face.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await settle(80)
    const input = document.querySelector<HTMLInputElement>('input[type="number"]')!
    input.value = '7'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('blur'))
    await settle()
    const done = [...document.querySelectorAll('button')].findLast(b => /done/i.test(b.textContent ?? ''))!
    done.click()
    await settle(300)
}

await pick()
const afterFailure = shown()
await pick()
console.log(`RESULT ${JSON.stringify({ afterFailure, writes, afterRetry: shown() })}`)
process.exit(0)
