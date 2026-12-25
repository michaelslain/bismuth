// Cases of quitSave.test.ts on the inputs that hold a value.
import './drawing/_dom'
import { afterEach, expect, test } from 'bun:test'

const { createComponent } = await import('solid-js')
const { render } = await import('solid-js/web')
const { saveEverything } = await import('./quitSave')
const { default: TaskCellComposer } = await import('./calendar/components/TaskCellComposer')
const { PropertyValueEditor } = await import('./bases/PropertyValueEditor')
const { default: HeatmapDayEditor } = await import('./bases/HeatmapDayEditor')
const { default: InlineTextInput } = await import('./ui/InlineTextInput')

let dispose = () => {}
afterEach(() => dispose())

const got: unknown[] = []
/** Show `part`, type `text` in its input and quit. */
async function quitWhileTyping(part: () => unknown, text: string) {
    got.length = 0
    const host = document.body.appendChild(document.createElement('div'))
    const stop = render(part as never, host)
    dispose = () => (stop(), host.remove())
    await new Promise(r => setTimeout(r, 5))
    const input = host.querySelector('input')!
    expect(document.activeElement).toBe(input)
    input.value = text
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    await saveEverything()
    return got
}
const onCommit = (v: unknown) => void got.push(v)
const onCancel = () => void got.push('cancelled')

test('a task half typed in a calendar day is added', async () => {
    const part = () => createComponent(TaskCellComposer, { destination: 'Tasks', onCommit, onCancel })
    expect(await quitWhileTyping(part, 'call the bank')).toEqual(['call the bank'])
})

test('a task that could not be written comes back to the input', async () => {
    const part = () =>
        createComponent(TaskCellComposer, { destination: 'Tasks', onCommit: async t => (onCommit(t), false), onCancel })
    expect(await quitWhileTyping(part, 'call the bank')).toEqual(['call the bank'])
    await new Promise(r => setTimeout(r, 5))
    expect(document.querySelector('input')!.value).toBe('call the bank')
})

test('a value emptied, or not a number yet, leaves what is stored', async () => {
    const number = () => createComponent(PropertyValueEditor, { kind: { kind: 'number' }, value: 5, onCommit, onCancel } as never)
    expect(await quitWhileTyping(number, '')).toEqual([])
    dispose()
    const day = () => createComponent(HeatmapDayEditor, { dateLabel: 'Tue Jul 8', value: 5, onSave: onCommit, onCancel })
    expect(await quitWhileTyping(day, '')).toEqual([])
})

test('a property value half typed is kept', async () => {
    const text = () => createComponent(PropertyValueEditor, { kind: { kind: 'text' }, value: 'old', onCommit, onCancel } as never)
    expect(await quitWhileTyping(text, 'new')).toEqual(['new'])
    dispose()
    const number = () => createComponent(PropertyValueEditor, { kind: { kind: 'number' }, value: 1, onCommit, onCancel } as never)
    expect(await quitWhileTyping(number, '42')).toEqual([42])
})

test('a heatmap value half typed is kept', async () => {
    const part = () => createComponent(HeatmapDayEditor, { dateLabel: 'Tue Jul 8', value: undefined, onSave: onCommit, onCancel })
    expect(await quitWhileTyping(part, '7')).toEqual([7])
})

test('a half-typed name renames nothing', async () => {
    const part = () => createComponent(InlineTextInput, { value: 'Meeting', onCommit, onCancel })
    expect(await quitWhileTyping(part, 'Meet')).toEqual([])
})
