// Visual spec for <TextInput> — the standard single- or multi-line text field.
//
// Props: value (controlled) + onInput; `multiline` swaps <input> for <textarea>;
// any other <input> attribute (placeholder, disabled, type="date"/"time"/…) passes
// through. Shares the `.ui-input` chrome (surface fill, soft border, accent focus ring)
// with Select so every form control looks identical.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, type JSX } from 'solid-js'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { loadHarperState } from '../editor/harperStore'
import { removeDictionaryWord } from '../editor/harper'
import MenuHost from './_MenuHost'
import TextInput from './TextInput'
import { TabScopeContext } from './tabScopeContext'
import { fontOf } from './_fontFace'

const meta = {
    title: 'UI/TextInput',
    component: TextInput,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof TextInput>

export default meta
type Story = StoryObj<typeof meta>

// TextInput is controlled, so each story owns local state to stay interactive.
// `multiline` is read here only to pick which branch to render — TextInputProps
// discriminates on a LITERAL `true`, so a plain `boolean` can never be forwarded
// directly (see TextInput.tsx).
function Controlled(props: {
    initial?: string
    multiline?: boolean
    placeholder?: string
    disabled?: boolean
    type?: string
}) {
    const [v, setV] = createSignal(props.initial ?? '')
    return (
        <div style={{ width: '320px' }}>
            {props.multiline ? (
                <TextInput
                    multiline
                    value={v()}
                    onInput={setV}
                    placeholder={props.placeholder}
                    disabled={props.disabled}
                />
            ) : (
                <TextInput
                    value={v()}
                    onInput={setV}
                    placeholder={props.placeholder}
                    disabled={props.disabled}
                    type={props.type}
                />
            )}
        </div>
    )
}

function Field(props: { label: string; children: JSX.Element }) {
    return (
        <div
            style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}
        >
            <span
                style={{
                    'font-family': 'var(--ui-font-stack)',
                    'font-size': 'var(--fs-ui)',
                    color: 'var(--text-muted)',
                }}
            >
                {props.label}
            </span>
            {props.children}
        </div>
    )
}

/** Empty single-line input showing the placeholder (mono UI hint). */
export const Placeholder: Story = {
    render: () => <Controlled placeholder="Search notes…" />,
}

/** Single-line input with a value (values render in the UI/mono font, --ui-font-stack). */
export const Filled: Story = {
    render: () => <Controlled initial="Meeting notes 2026-07-07" />,
}

/** Focused — the accent underline + inset shadow treatment, no outline box. `play` focuses the
 *  field so the screenshot captures the state rather than just the CSS existing. */
export const Focused: Story = {
    render: () => <Controlled initial="Meeting notes 2026-07-07" />,
    play: async ({ canvasElement }) => {
        const el = canvasElement.querySelector<HTMLInputElement>('input')
        expect(el).not.toBeNull()
        el!.focus()
        await expect(document.activeElement).toBe(el)
    },
}

/** Multi-line variant → <textarea> (min-height, no resize). */
export const Multiline: Story = {
    render: () => (
        <Controlled multiline initial={'First line\nSecond line\nThird line'} />
    ),
}

/** Multiline with an explicit `rows` + a `ref` — the shape NoteTitle needs (a `<textarea>`-typed
 *  ref and `rows` only typecheck once `multiline` discriminates the union in TextInput.tsx). */
let mrRef: HTMLTextAreaElement | undefined

export const MultilineRows: Story = {
    render: () => {
        const [v, setV] = createSignal('First line\nSecond line')
        return (
            <div style={{ width: '320px' }}>
                <TextInput
                    ref={el => (mrRef = el)}
                    multiline
                    rows={3}
                    value={v()}
                    onInput={setV}
                    data-testid="ti-multiline-rows"
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const el = canvasElement.querySelector<HTMLTextAreaElement>(
            '[data-testid="ti-multiline-rows"]',
        )
        expect(el).not.toBeNull()
        expect(el!.tagName).toBe('TEXTAREA')
        expect(el!.rows).toBe(3)
        // proves the ref TextInput passes back is genuinely the rendered textarea, not just
        // an HTMLTextAreaElement-shaped value the multiline branch happened to typecheck as.
        expect(mrRef).toBe(el)
    },
}

/** Disabled state. */
export const Disabled: Story = {
    render: () => <Controlled initial="Read only" disabled />,
}

/** A pass-through native type (date) reusing the same chrome. */
export const DateType: Story = {
    render: () => <Controlled type="date" initial="2026-07-07" />,
}

/** `plain` drops the `.ui-input` surface/border chrome for fields that read as text rather than
 *  a control — a modal's large title field, an inline rename (EventModal's title field,
 *  CategoryPanel's inline category rename). `play` proves the variant actually differs from the
 *  default: the plain input's computed `border-style` is `none`, the default one's is not. */
export const Plain: Story = {
    render: () => (
        <div
            style={{
                display: 'flex',
                'flex-direction': 'column',
                gap: '16px',
                width: '320px',
            }}
        >
            <TextInput
                value="Default chrome"
                onInput={() => {}}
                data-testid="ti-default"
            />
            <TextInput
                plain
                value="Plain chrome"
                onInput={() => {}}
                data-testid="ti-plain"
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const def = canvasElement.querySelector<HTMLInputElement>(
            '[data-testid="ti-default"]',
        )
        const plain = canvasElement.querySelector<HTMLInputElement>(
            '[data-testid="ti-plain"]',
        )
        expect(def).not.toBeNull()
        expect(plain).not.toBeNull()
        expect(getComputedStyle(plain!).borderStyle).toBe('none')
        expect(getComputedStyle(def!).borderStyle).not.toBe('none')
    },
}

/** `plain` and the default start at the SAME x (the native padding is reset), share the `--faint`
 *  placeholder with FormControl/SearchBar, and both dim to `--faint` when disabled — before, plain
 *  started ~2px right, hinted in `--text-muted` and had no disabled rule. */
export const PlainMatchesDefault: Story = {
    render: () => (
        <div
            style={{
                display: 'flex',
                'flex-direction': 'column',
                gap: '16px',
                width: '320px',
            }}
        >
            <TextInput value="" placeholder="hint" onInput={() => {}} data-testid="pm-default" />
            <TextInput plain value="" placeholder="hint" onInput={() => {}} data-testid="pm-plain" />
            <TextInput plain disabled value="read only" onInput={() => {}} data-testid="pm-disabled" />
            <TextInput plain multiline value="" onInput={() => {}} data-testid="pm-area" />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const q = (id: string) =>
            canvasElement.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!
        const faint = (() => {
            const probe = document.createElement('div')
            probe.style.color = 'var(--faint)'
            canvasElement.appendChild(probe)
            const c = getComputedStyle(probe).color
            probe.remove()
            return c
        })()
        const def = q('pm-default')
        const plain = q('pm-plain')
        await expect(Math.round(plain.getBoundingClientRect().left)).toBe(
            Math.round(def.getBoundingClientRect().left),
        )
        await expect(getComputedStyle(plain).paddingLeft).toBe('0px')
        await expect(getComputedStyle(def, '::placeholder').color).toBe(faint)
        await expect(getComputedStyle(plain, '::placeholder').color).toBe(faint)
        await expect(getComputedStyle(q('pm-disabled')).color).toBe(faint)
        await expect(getComputedStyle(q('pm-disabled')).opacity).toBe('1')
        await expect(getComputedStyle(q('pm-area')).resize).toBe('none')
    },
}

/** Every state side by side. */
export const Gallery: Story = {
    render: () => (
        <div
            style={{ display: 'flex', 'flex-direction': 'column', gap: '20px' }}
        >
            <Field label="placeholder">
                <Controlled placeholder="Search notes…" />
            </Field>
            <Field label="filled">
                <Controlled initial="Meeting notes 2026-07-07" />
            </Field>
            <Field label="disabled">
                <Controlled initial="Read only" disabled />
            </Field>
            <Field label="multiline">
                <Controlled multiline initial={'First line\nSecond line'} />
            </Field>
        </div>
    ),
}

/** Inside a TabScope the field is a Tab stop (0); an explicit tabindex still wins. */
export const TabScoped: Story = {
    render: () => (
        <TabScopeContext.Provider value={true}>
            <div style={{ display: 'flex', gap: '8px', width: '420px' }}>
                <TextInput value="" onInput={() => {}} data-testid="ts-default" />
                <TextInput
                    value=""
                    onInput={() => {}}
                    tabindex={-1}
                    data-testid="ts-explicit"
                />
                <TextInput
                    value=""
                    onInput={() => {}}
                    tabIndex={-1}
                    data-testid="ts-camel"
                />
            </div>
        </TabScopeContext.Provider>
    ),
    play: async ({ canvasElement }) => {
        const q = (id: string) =>
            canvasElement.querySelector<HTMLInputElement>(
                `[data-testid="${id}"]`,
            )!
        await expect(q('ts-default').getAttribute('tabindex')).toBe('0')
        await expect(q('ts-explicit').getAttribute('tabindex')).toBe('-1')
        await expect(q('ts-camel').getAttribute('tabindex')).toBe('-1')
    },
}

const isMarked = (el: Element) => (el as HTMLElement).style.backgroundImage.includes('spelling')

/** Right-click the letter at `at` of a one-line field. */
function rightClickLetter(el: HTMLInputElement, at: number) {
    const box = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    const pen = document.createElement('canvas').getContext('2d')!
    pen.font = fontOf(el)
    const x = box.left + parseFloat(cs.paddingLeft) + pen.measureText(el.value.slice(0, at)).width
    fireEvent.contextMenu(el, { clientX: x, clientY: box.top + box.height / 2 })
}

/** Try it: `checkSpelling` puts a note's red line under a misspelled word, and a right-click on the
 *  word gives a note's fixes. A field without it (the last one, a path) shows none. */
export const Spelling: Story = {
    render: () => {
        const [line, setLine] = createSignal('Ask Sam about the regenrated report')
        const [text, setText] = createSignal(
            'The first line wraps, because it is longer than the field is wide, and it holds a mispeled word.\n\nThe second one has anothr.',
        )
        const [path, setPath] = createSignal('notes/regenrated')
        return (
            <MenuHost>
                <div style={{ display: 'flex', 'flex-direction': 'column', gap: '20px', width: '320px' }}>
                    <Field label="prose">
                        <TextInput checkSpelling value={line()} onInput={setLine} aria-label="prose" />
                    </Field>
                    <Field label="prose, multiline">
                        <TextInput checkSpelling multiline rows={5} value={text()} onInput={setText} aria-label="long prose" />
                    </Field>
                    <Field label="a path">
                        <TextInput value={path()} onInput={setPath} aria-label="path" />
                    </Field>
                </div>
            </MenuHost>
        )
    },
    play: async ({ canvasElement }) => {
        const field = (name: string) => within(canvasElement).getByLabelText<HTMLInputElement>(name)
        await waitFor(() => expect(isMarked(field('prose'))).toBe(true), { timeout: 20000 })
        await waitFor(() => expect(isMarked(field('long prose'))).toBe(true), { timeout: 5000 })
        await expect(isMarked(field('path'))).toBe(false)
    },
}

/** The first fix takes the word's place, and the line goes. */
export const SpellingFixed: Story = {
    render: Spelling.render,
    play: async ({ canvasElement }) => {
        const el = within(canvasElement).getByLabelText<HTMLInputElement>('prose')
        await waitFor(() => expect(isMarked(el)).toBe(true), { timeout: 20000 })
        rightClickLetter(el, 'Ask Sam about the rege'.length)
        const fix = await within(document.body).findByText('→ regenerated')
        await userEvent.click(fix)
        await expect(el.value).toBe('Ask Sam about the regenerated report')
        await waitFor(() => expect(isMarked(el)).toBe(false), { timeout: 5000 })
    },
}

/** A word added to the dictionary from one field loses its line in every field. */
export const SpellingAddedToDictionary: Story = {
    render: () => {
        const [a, setA] = createSignal('the zorbified plan')
        const [b, setB] = createSignal('one more zorbified plan')
        return (
            <MenuHost>
                <div style={{ display: 'flex', 'flex-direction': 'column', gap: '20px', width: '320px' }}>
                    <TextInput checkSpelling value={a()} onInput={setA} aria-label="first" />
                    <TextInput checkSpelling value={b()} onInput={setB} aria-label="second" />
                </div>
            </MenuHost>
        )
    },
    play: async ({ canvasElement }) => {
        await removeDictionaryWord('zorbified')
        const field = (name: string) => within(canvasElement).getByLabelText<HTMLInputElement>(name)
        await waitFor(() => expect(isMarked(field('first')) && isMarked(field('second'))).toBe(true), { timeout: 20000 })
        rightClickLetter(field('first'), 'the zorb'.length)
        await userEvent.click(await within(document.body).findByText('Add to dictionary'))
        await waitFor(() => expect(isMarked(field('first')) || isMarked(field('second'))).toBe(false), { timeout: 5000 })
        await expect(loadHarperState().words).toContain('zorbified')
        await removeDictionaryWord('zorbified')
        await waitFor(() => expect(isMarked(field('second'))).toBe(true), { timeout: 5000 })
    },
}
