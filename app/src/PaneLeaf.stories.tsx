// Visual spec for <PaneLeaf> — one pane's full chrome: an optional header, its content
// (here always the graph-tab sentinel, which needs no vault/transport at all — see PaneContent),
// and the two drop affordances layered on top mid-drag.
//
// WHY THIS FILE EXISTS: `.pane-leaf`/`.pane-body` (PaneLeaf.module.css) and the family PaneHeader.stories.tsx +
// PaneDropZone.stories.tsx already cover move from the global stylesheets into the shared
// PaneTree.module.css. Recorded BEFORE that move, per THE RECIPE.
//
// NO FIXTURE SEAM NEEDED: `node.content` is the `::graph` sentinel (`GRAPH_TAB`), which
// PaneContent routes to a bare `<div data-graph-host class="full" />` placeholder with no fetch —
// the real WebGL graph lives in App's always-mounted `.graph-floater`, so no transport, vault or
// fakeTransport wiring is needed to mount a pane leaf in isolation.
//
// dragState is a plain accessor returning a static IDLE-shaped object per story; `WithActiveZone`
// and `WithReferenceCue` shape it to pose PaneDropZone's two variants (see PaneDropZone.stories.tsx
// for why no other instrument can reach them).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { PaneLeaf } from './PaneLeaf'
import { GRAPH_TAB } from './tabIds'
import type { DragState } from './dnd/viewDrag'
import type { Leaf } from './panes'

const noop = () => {}
const noopArr = () => []

const leafNode: Leaf = { kind: 'leaf', id: 'leaf-1', content: GRAPH_TAB }

// A note pane, for the reference-cue story below — the ::graph sentinel above is not markdown, so
// `isEditorReferenceDrop` would never fire for it.
const noteLeafNode: Leaf = { kind: 'leaf', id: 'leaf-1', content: 'Alpha.md' }

const idleDrag: DragState = {
    active: false,
    descriptor: null,
    x: 0,
    y: 0,
    grabDX: 0,
    grabDY: 0,
    target: null,
}

const baseProps = {
    node: leafNode,
    focusId: 'leaf-1',
    onFocus: noop,
    onResize: noop,
    onMenu: noop,
    onClose: noop,
    onStartPaneDrag: noop,
    onSaved: noop,
    onOpen: noop,
    onEmptyPick: noop,
    noteNames: noopArr,
    memoryNames: noopArr,
    tagNames: noopArr,
}

const meta = {
    title: 'App/PaneLeaf',
    component: PaneLeaf,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof PaneLeaf>

export default meta
type Story = StoryObj<typeof meta>

const Wrap = (props: { children: unknown }) => (
    <div
        style={{
            width: '360px',
            height: '260px',
            border: '1px solid var(--border-soft)',
        }}
    >
        {props.children as never}
    </div>
)

/** A single unsplit pane — `showHeader` false, so no breadcrumb, just the content. */
export const Default: Story = {
    render: () => (
        <Wrap>
            <PaneLeaf
                {...baseProps}
                showHeader={false}
                dragState={() => idleDrag}
            />
        </Wrap>
    ),
}

/** A split pane — `showHeader` true renders the <PaneHeader> breadcrumb, and this leaf is the
 *  tree's focused one, so its title is undimmed. */
export const WithHeaderFocused: Story = {
    render: () => (
        <Wrap>
            <PaneLeaf
                {...baseProps}
                showHeader={true}
                dragState={() => idleDrag}
            />
        </Wrap>
    ),
}

/** `dragState` reports this leaf as the live drop target with the `left` zone — the only way to
 *  pose `.pane-dropzone` mid-render outside PaneDropZone's own isolated stories. */
export const WithActiveZone: Story = {
    render: () => (
        <Wrap>
            <PaneLeaf
                {...baseProps}
                showHeader={false}
                dragState={() => ({
                    ...idleDrag,
                    active: true,
                    target: {
                        kind: 'pane',
                        leafId: 'leaf-1',
                        zone: 'left',
                        editor: false,
                    },
                })}
            />
        </Wrap>
    ),
}

/** Row 74c: a note dragged from the tree over ANOTHER note's editor (`editor: true` — the pane
 *  hosts a live CodeMirror view), at a point that under the new `referenceZoneForPoint` geometry
 *  still resolves to `center` (almost the whole pane, not just the old middle 36% box) — renders
 *  the full-pane reference cue, not the quadrant split highlight. */
export const WithReferenceCue: Story = {
    render: () => (
        <Wrap>
            <PaneLeaf
                {...baseProps}
                node={noteLeafNode}
                showHeader={false}
                dragState={() => ({
                    ...idleDrag,
                    active: true,
                    descriptor: {
                        kind: 'note',
                        path: 'Beta.md',
                        label: 'Beta',
                        width: 10,
                    },
                    target: {
                        kind: 'pane',
                        leafId: 'leaf-1',
                        zone: 'center',
                        editor: true,
                    },
                })}
            />
        </Wrap>
    ),
}

/** The same drop from a split pane's HEADER (a `pane` descriptor carrying its note's path), in a
 *  split (`showHeader`): the source no longer changes the drop, so the middle of another note shows
 *  the reference cue a tree row would — not the replace box that used to swap the pane out. */
export const WithReferenceCueFromPaneHeader: Story = {
    render: () => (
        <Wrap>
            <PaneLeaf
                {...baseProps}
                node={noteLeafNode}
                showHeader={true}
                dragState={() => ({
                    ...idleDrag,
                    active: true,
                    descriptor: {
                        kind: 'pane',
                        tabId: 'tab-1',
                        leafId: 'leaf-2',
                        label: 'Beta',
                        width: 10,
                        path: 'Beta.md',
                    },
                    target: {
                        kind: 'pane',
                        leafId: 'leaf-1',
                        zone: 'center',
                        editor: true,
                    },
                })}
            />
        </Wrap>
    ),
}

// A chat pane: a drag over its middle mentions the file in the chat; over its outer band it
// splits, the same as on a note (dnd/noteRef.ts `isChatReferenceDrop`).
const chatLeafNode: Leaf = { kind: 'leaf', id: 'leaf-1', content: '::chat:story-chat' }
const betaFromTab = {
    kind: 'tab' as const,
    tabId: 'tab-2',
    label: 'Beta',
    width: 10,
    path: 'Beta.md',
}

/** A tab carrying a note, dragged over the middle of a chat pane: the reference cue, since the
 *  drop adds a `[[mention]]` to the chat's message. */
export const ChatMiddleMentions: Story = {
    render: () => (
        <Wrap>
            <PaneLeaf
                {...baseProps}
                node={chatLeafNode}
                showHeader={true}
                dragState={() => ({
                    ...idleDrag,
                    active: true,
                    descriptor: betaFromTab,
                    target: { kind: 'pane', leafId: 'leaf-1', zone: 'center', editor: false },
                })}
            />
        </Wrap>
    ),
}

/** The same tab over the chat pane's bottom band: the split preview, since the drop puts the note
 *  below the chat. */
export const ChatEdgeSplits: Story = {
    render: () => (
        <Wrap>
            <PaneLeaf
                {...baseProps}
                node={chatLeafNode}
                showHeader={true}
                dragState={() => ({
                    ...idleDrag,
                    active: true,
                    descriptor: betaFromTab,
                    target: { kind: 'pane', leafId: 'leaf-1', zone: 'down', editor: false },
                })}
            />
        </Wrap>
    ),
}
