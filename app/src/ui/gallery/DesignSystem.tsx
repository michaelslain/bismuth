// Story kit: the whole design system in one theme. Tokens come from the registry and components from
// their own stories, so a token or component added to the app shows up here by itself.
import { createComponent, createSignal, ErrorBoundary, For, onCleanup, onMount, Show, type Component, type JSX } from 'solid-js'
import { DESIGN_TOKENS, TOKEN_GROUPS, type TokenDef } from '../../../../core/src/theme/designTokens'
import { PALETTE_KEYS } from '../../../../core/src/theme/palette'
import { PALETTES, type ThemeName } from '../../../../core/src/theme/tokens'
import Heading from '../Heading'
import Tex from '../Tex'
import Text from '../Text'
import styles from './DesignSystem.module.css'

type Draw = (args: Record<string, unknown>, context: unknown) => JSX.Element
type Decorator = (story: () => JSX.Element, context: unknown) => JSX.Element
type Annotations = { args?: Record<string, unknown>; render?: Draw; decorators?: Decorator | Decorator[]; parameters?: Record<string, unknown> }
type Meta = Annotations & { title: string; component?: Component<Record<string, unknown>> }
type Module = { default: Meta } & Record<string, unknown>
const MODULES = import.meta.glob<Module>(['../**/*.stories.tsx', '!./_*', '!./DesignSystem.stories.tsx', '!./ThemeMark*.stories.tsx'], { eager: true })

/** Stories that prove a behaviour or a bug fix and look like one already shown. */
const BEHAVIOUR = /^(Playground|Interactive|Animated|Remount|.*(Rebind|Escape|Focus(ed)?(Lands|Follows|Never|Guard)|LateBody|NearB|NearR|NearT|Commits|Reverts|StopsThe|Blur|Dismiss|Swaps|Hides|Unwired|Remount|OnlyAfter|Keyboard|Keeps|KeepsText|ArrowThen|InvalidSnaps|Truncation|Pass?Through|WithCallerClass|CallerClass|BoundToControl|IsBound|TabStops|TabScoped|TabOrder|Cycles|Twice|Ignores|Clamped|Survives|BelowTheFloor|AcrossThemes|Against|Replaces|ThemeSwitch|VsOld|SheenVs).*)$/
/** Shown elsewhere on the page, or about switching themes. */
const SKIP = new Set(['CustomTheme', 'CustomThemePanel', 'Paper', 'TabScope', 'DesignSystem', 'BismuthWord', 'NoteProse', 'FontSpecimen'])
/** One story of each look, for a component whose file mostly tests widths. */
const ONLY: Record<string, string> = {
    ViewBar: 'AllRegions CrumbOnly WithTabsAndActions CrumbWithModeSwitcher ManyControlsWide ManyControlsNarrowOverflow Quiet Flush',
    GlyphArt: 'Compact Live',
    MarkdownTable: 'AutoSizedColumns CalloutTable',
    MarkdownField: 'Filled Placeholder',
    MilkdownField: 'Filled Empty',
    TagsField: 'Idle TypingShowsSuggestions Multiselect',
    DiffView: 'Default LongLines Truncated Binary',
}

/** Components that open over the page: each gets a small window of its own, so its story can open it. */
const FRAMED: Record<string, [id: string, w: number, h: number][]> = {
    AnchoredPopover: [['ui-anchoredpopover--open-below', 440, 160]],
    BarOverflow: [['ui-viewbar--many-controls-narrow-panel-open', 520, 280]],
    BarSettings: [['ui-barsettings--open', 520, 160]],
    ColorChip: [['ui-colorchip--open', 440, 160]],
    ContextMenu: [['ui-contextmenu--default', 440, 320], ['ui-contextmenu--with-quick-actions-and-disabled-row', 520, 320]],
    FormModal: [['ui-formmodal--default', 720, 480]],
    GalleryHost: [['ui-gallery-galleryhost--gallery-open', 720, 520]],
    Modal: [['ui-modal--default', 720, 360]],
    ModalBody: [['ui-modalbody--scrolls-when-tall', 720, 480]],
    ModalFooter: [['ui-modalfooter--leading-and-trailing', 720, 96]],
    ModalHeader: [['ui-modalheader--with-subtitle', 720, 96], ['ui-modalheader--danger-tone', 720, 96]],
    Popover: [['ui-popover--with-menu-items', 440, 280], ['ui-popover--tones', 520, 280]],
    QuickActionRail: [['ui-popover-quickactionrail--several-actions', 440, 160]],
    SymbolGallery: [['ui-gallery-symbolgallery--icon-source', 720, 560], ['ui-gallery-symbolgallery--emoji-source', 720, 560]],
    ToastHost: [['ui-toasthost--stack-with-action', 520, 128], ['ui-toasthost--danger', 520, 128], ['ui-toasthost--persistent-progress', 520, 128]],
    TooltipHost: [['ui-tooltiphost--below', 440, 160], ['ui-tooltiphost--with-shortcut', 440, 160]],
}

/** The parts a person thinks in, in reading order. A component in none of them lands in "everything else". */
const FAMILIES: [name: string, parts: string][] = [
    ['text', 'Heading HeadingRamp Text Label SectionLabel InlineCode ErrorText EmptyValue Tex NoteLink Kbd Badge Tag'],
    ['buttons and toggles', 'Button TextButton IconButton IconTextButton CloseButton RemoveRowButton BlockCopyButton FoldButton FoldArrow PlainButton SegmentedToggle ChipToggle BracketToggle ToggleRow TaskMark DisclosureChevron'],
    ['fields', 'Field FormControl TextInput InlineTextInput PromptInput PathField SearchBar SuggestInput TagsField Select TimeField MonthCalendar StepSlider ZoomSteps Stars FilePicker EditableLabel MarkdownField MilkdownField MessageBox ColorChip Swatch ValueChip StatusDot'],
    ['bars', 'Band ViewBar IconBar BarLabel BarTwin BarOverflow BarSettings Readout'],
    ['lists and rows', 'ListRow RowList RowActions OptionRow PickRow PaletteRow GroupHeader Disclosure Collapsible DropCue'],
    ['menus, dialogs and messages', 'MenuRow PopoverList QuickActionRail Popover AnchoredPopover ContextMenu TooltipHost ToastHost Modal ModalHeader ModalBody ModalFooter FormModal GalleryHost SymbolGallery'],
    ['blocks', 'Card Callout CodeBlock CodeHeader MarkdownTable DiffView EmptyState LoadingDots SettingsSection SettingsGrid SettingsField SettingsHint'],
    ['borders and typed drawing', 'DashRule AsciiCellEdges AsciiTree AsciiMeter AsciiChart GlyphArt'],
    ['the mark', 'Wordmark Caret Sheen'],
]

/** Whole surfaces, where the parts meet. */
const SURFACES: [name: string, id: string, h: number][] = [
    ['the app', 'app-app--default', 720],
    ['a note', 'editor-editor--mixed-typography', 640],
    ['math in a note', 'editor-editor--math-in-notes', 480],
    ['table', 'bases-tableview--grouped', 480],
    ['kanban', 'bases-kanbanview--default', 560],
    ['cards', 'bases-cardsview--default', 480],
    ['calendar', 'bases-calendarview--month-with-events', 720],
    ['chart', 'bases-baseview--bar-chart', 480],
    ['graph', 'graph-graphview--default', 560],
    ['chat', 'app-chatview--default', 640],
    ['terminal', 'app-terminal--ansi-palette', 240],
]

/** Draws one story the way Storybook does: its args over the file's, inside its decorators, then the file's. */
const drawStory = (meta: Meta, story: Annotations | Draw, name: string) => {
    const own: Annotations = typeof story === 'function' ? { render: story } : story
    const args = { ...meta.args, ...own.args }
    const context = { args, name, title: meta.title, component: meta.component, globals: {}, parameters: { ...meta.parameters, ...own.parameters }, viewMode: 'story' }
    const render = own.render ?? meta.render ?? (a => createComponent(meta.component!, a))
    const wrap = [own.decorators ?? [], meta.decorators ?? []].flat()
    return wrap.reduce<() => JSX.Element>((inner, d) => () => d(inner, context), () => render(args, context))()
}

const words = (s: string) => s.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([A-Z0-9])([A-Z][a-z])/g, '$1 $2').toLowerCase()
/** A token as the browser resolves it, so one mixed from others has its real value. */
const live = (key: string) => {
    const s = document.body.appendChild(document.createElement('span'))
    s.style.color = `var(--${key})`
    const c = getComputedStyle(s).color
    s.remove()
    return c
}
/** The font a stack shows, by its real name; any other value as it is. */
const named = (stack: string) => stack.replace(/^["']([^"']+)["'].*$/, '$1')
const raw = (key: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${key}`).trim()

/** Any CSS colour as [r, g, b, a], painted on one pixel. */
const rgba = (css: string): [number, number, number, number] => {
    const c = new OffscreenCanvas(1, 1).getContext('2d')!
    c.fillStyle = css
    c.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data
    return [r, g, b, a / 255]
}
const lum = (c: number[]) => c.slice(0, 3).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
const contrast = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

const Frame: Component<{ id: string; theme: string; w?: number; h: number }> = props => {
    const [near, setNear] = createSignal(false)
    let box!: HTMLDivElement
    onMount(() => {
        const io = new IntersectionObserver(e => e.some(x => x.isIntersecting) && (setNear(true), io.disconnect()), { rootMargin: '900px' })
        io.observe(box)
        onCleanup(() => io.disconnect())
    })
    return (
        <div ref={box} data-frame={props.id} style={{ width: props.w ? `${props.w}px` : '100%', height: `${props.h}px`, 'max-width': '100%' }}>
            <Show when={near()}>
                <iframe class={styles.frame} title={props.id} src={`iframe.html?id=${props.id}&viewMode=story&globals=theme:${props.theme}`} style={{ width: '100%', height: `${props.h}px` }} onLoad={e => {
                    // Storybook's own white loading page never shows: the frame appears with its story
                    const f = e.currentTarget
                    const show = (left: number) => (left < 1 || f.contentDocument?.querySelector('#storybook-root > *, body.sb-show-main') ? f.setAttribute('data-ready', '') : setTimeout(() => show(left - 1), 100))
                    show(100)
                }} />
            </Show>
        </div>
    )
}

const State: Component<{ name: string; wide?: boolean; children: JSX.Element }> = props => (
    <div class={styles.state} classList={{ [styles.wide]: props.wide }}>
        <Text size="micro" tone="faint">{props.name}</Text>
        <div class={styles.stage}>{props.children}</div>
    </div>
)

type Part = { name: string; meta: Meta; stories: [string, unknown][] }
const PARTS: Part[] = Object.entries(MODULES).map(([path, m]) => {
    const all = Object.entries(m).filter(([k]) => k !== 'default' && !k.startsWith('__'))
    const name = path.split('/').pop()!.replace('.stories.tsx', '')
    const seen = all.filter(([k]) => (ONLY[name] ? ONLY[name].split(' ').includes(k) : !BEHAVIOUR.test(k)))
    return { name, meta: m.default, stories: seen.length ? seen : all.slice(0, 1) }
}).filter(p => !SKIP.has(p.name))
const REST = PARTS.filter(p => !FAMILIES.some(([, parts]) => parts.split(' ').includes(p.name)))
/** A part this wide on its own takes the whole row. */
const WIDE = /^(Band|ViewBar|BarLabel|BarTwin|DiffView|MarkdownTable|AsciiChart|GlyphArt|CodeBlock|SettingsGrid|HeadingRamp|MilkdownField|MarkdownField)$/

const PartRow: Component<{ part: Part; theme: string }> = props => (
    <div class={styles.row} data-part={props.part.name}>
        <Text>{props.part.name}</Text>
        <div class={styles.states}>
            <Show
                when={FRAMED[props.part.name]}
                fallback={
                    <For each={props.part.stories}>
                        {([key, story]) => (
                            <State name={words(key)} wide={WIDE.test(props.part.name)}>
                                <ErrorBoundary fallback={e => <Text tone="danger">did not draw: {String(e)}</Text>}>{drawStory(props.part.meta, story as Annotations, key)}</ErrorBoundary>
                            </State>
                        )}
                    </For>
                }
            >
                {frames => <For each={frames()}>{([id, w, h]) => <State name={words(id.split('--')[1].replace(/-/g, ' '))}><Frame {...{ id, w, h }} theme={props.theme} /></State>}</For>}
            </Show>
        </div>
    </div>
)

const Color: Component<{ name: string; value: string }> = props => (
    <div class={styles.token} data-color={props.name}>
        <div class={styles.swatch} style={{ background: props.value }} />
        <div>
            <Text as="div" truncate>{props.name}</Text>
            <Text as="div" tone="muted" truncate>{props.value}</Text>
        </div>
    </div>
)

const TokenRow: Component<{ token: TokenDef }> = props => (
    <div class={styles.facts}>
        <Text>{props.token.key}</Text>
        <Text tone="muted" truncate>{named(raw(props.token.key)) || 'none'}</Text>
        <Show when={props.token.kind === 'length' && props.token.group !== 'line-height'} fallback={<Text tone="faint" truncate>{props.token.doc}</Text>}>
            <div class={styles.bar} style={{ width: `max(0px, var(--${props.token.key}))` }} />
        </Show>
    </div>
)

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 !?&@#%()[]{}<>/\\|+-=*~_.,:;\'"'
const Face: Component<{ role: string; use: string; stack: string; size: string; weight?: string }> = props => (
    <div>
        <Text as="div" tone="faint">{props.role}</Text>
        <div class={styles.glyphs} style={{ 'font-family': props.stack, 'font-size': props.size, 'line-height': 1.6 }}>
            <div>{named(props.stack)}</div>
            <div>{GLYPHS}</div>
            <div style={{ 'font-weight': 700 }}>The board gave him exact instructions</div>
        </div>
        <Text as="div" tone="muted">{props.use}</Text>
    </div>
)

const PAIRS: [string, string][] = ['bg', 'editor', 'rail', 'surface-1', 'surface-2', 'menu-bg'].flatMap(b => ['fg', 'text-muted', 'accent'].map(f => [f, b] as [string, string])).concat([['on-accent', 'accent'], ['danger', 'bg'], ['success', 'bg'], ['warning', 'bg'], ['term-fg', 'term-bg']])

const DesignSystem: Component<{ theme: string; about: string }> = props => {
    const sections = ['fonts', 'colors', 'contrast', 'sizes and spacing', ...FAMILIES.map(f => f[0]), ...(REST.length ? ['everything else'] : []), 'in the app']
    const slug = (s: string) => s.replace(/[^a-z]+/g, '-')
    // Some states focus themselves as they mount, which would scroll the page down to them: it opens
    // at its top, and stays there until the person moves it.
    onMount(() => {
        const top = () => window.scrollTo(0, 0)
        const acts = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const
        const stop = () => {
            window.removeEventListener('scroll', top)
            acts.forEach(a => window.removeEventListener(a, stop, true))
            clearTimeout(timer)
        }
        const timer = setTimeout(stop, 6000)
        window.addEventListener('scroll', top)
        acts.forEach(a => window.addEventListener(a, stop, true))
        onCleanup(stop)
        top()
    })
    const Section: Component<{ name: string; children: JSX.Element }> = p => (
        <section id={slug(p.name)} class={styles.section}><Heading level={2}>{p.name}</Heading>{p.children}</section>
    )
    const OTHER = TOKEN_GROUPS.filter(g => DESIGN_TOKENS.some(t => t.group === g && t.kind !== 'color'))
    return (
        <div class={styles.page} data-design-system={props.theme}>
            <Heading level={1}>{props.theme}</Heading>
            <div class={styles.about}><Text as="div" tone="muted">{props.about}</Text></div>
            <nav class={styles.index}><For each={sections}>{s => <a href={`#${slug(s)}`} onClick={e => { e.preventDefault(); document.getElementById(slug(s))?.scrollIntoView() }}>{s}</a>}</For></nav>

            <Section name="fonts">
                <div class={`${styles.fonts} ${styles.group}`}>
                    <Face role="ui font" use="bars, lists, tables, code, terminal, graph" stack={raw('ui-font-stack')} size="var(--fs-ui)" />
                    <Face role="prose font" use="notes, chat, card titles, descriptions" stack={raw('prose-font')} size="var(--prose-font-size)" />
                    <Face role="heading font" use="note title and ##" stack={raw('heading-font')} size="var(--fs-h2)" />
                    <div><Text as="div" tone="faint">equations</Text><Tex tex={'E = -\\frac12 \\sum_{i,j} w_{ij} s_i s_j'} display /><Tex tex={'\\int_0^\\infty e^{-\\beta x}\\,dx = \\beta^{-1}'} display /></div>
                </div>
            </Section>

            <Section name="colors">
                <div class={styles.group}>
                    <div class={styles.swatches}><For each={PALETTE_KEYS}>{key => <Color name={key} value={PALETTES[props.theme as ThemeName][key]} />}</For></div>
                </div>
                <div class={styles.group}><Text as="div" tone="muted">Every other color is one of these or a mix of them: hover, selection, callouts, the graph, the map, the terminal.</Text></div>
            </Section>

            <Section name="contrast">
                <div class={`${styles.pairs} ${styles.group}`}>
                    <For each={PAIRS}>{([f, b]) => {
                        const r = contrast(rgba(live(f)), rgba(live(b)))
                        return <div class={styles.pair} data-pair={`${f}/${b}`} data-ratio={r.toFixed(2)} style={{ background: `var(--${b})`, color: `var(--${f})` }}><span>{f} on {b}</span><span>{r.toFixed(1)}</span></div>
                    }}</For>
                </div>
            </Section>

            <Section name="sizes and spacing">
                <For each={OTHER}>{g => <div class={styles.group}><Text as="div" tone="faint">{g}</Text><For each={DESIGN_TOKENS.filter(t => t.group === g && t.kind !== 'color')}>{t => <TokenRow token={t} />}</For></div>}</For>
            </Section>

            <For each={FAMILIES}>{([name, parts]) => <Section name={name}><div class={styles.group}><For each={parts.split(' ').flatMap(n => PARTS.filter(p => p.name === n))}>{part => <PartRow part={part} theme={props.theme} />}</For></div></Section>}</For>
            <Show when={REST.length}><Section name="everything else"><div class={styles.group}><For each={REST}>{part => <PartRow part={part} theme={props.theme} />}</For></div></Section></Show>

            <Section name="in the app">
                <For each={SURFACES}>{([name, id, h]) => <div class={styles.group}><Text as="div" tone="faint">{name}</Text><Frame {...{ id, h }} theme={props.theme} /></div>}</For>
            </Section>
        </div>
    )
}

export default DesignSystem
