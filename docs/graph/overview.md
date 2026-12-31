# Knowledge graph

The knowledge graph is a page (no file sits behind it) and, unless you choose another [home page](../settings/status-bar.md#home-page), Bismuth's home tab: every note, tag and (when the daemon is on) memory in your vault drawn as one map, laid out so linked things sit together. This page is for anyone who wants to read or drive that map, and for engineers who change how it is built, laid out or drawn.

In the app, a node is a character on a grid, not a dot: `@` for a hub, `o` for a linked note and `.` for a leaf. The same graph is available as JSON from the shell, here for a vault with `Index.md` and `reading/My Note.md`:

```bash
bismuth graph --vault ~/vault
```

```json
{"nodes":[{"id":"Index","label":"Index","kind":"note","folder":"(root)"},
          {"id":"reading/My Note","label":"My Note","kind":"note","folder":"reading"},
          {"id":"tag:book","label":"#book","kind":"tag"}],
 "edges":[{"from":"Index","to":"tag:book","kind":"tag"},
          {"from":"reading/My Note","to":"Index","kind":"link"},
          {"from":"reading/My Note","to":"tag:book","kind":"tag"}]}
```

The command prints the 2nd-brain graph, plus the memory graph when you pass `--memory <dir>`. It carries no layout positions, which the server adds.

## Open and read the graph

By default the graph is the first tab of every window, and it reopens if you close every tab; the `homePage` setting names [another page](../settings/status-bar.md#home-page). It opens on the groups of your vault, each drawn as a box with its name, its number of notes and its best linked notes. Zoom in on a box, or click it, to see what is inside it, down to the notes: click a note to open it. Hover a box or a node to dim everything it has no link to.

The graph's toolbar holds these controls.

| Control | What it does |
|---|---|
| `2nd` / `3rd` / `both` | Which brain to draw: the vault, the daemon's memory, or both with the links across |
| `2d` / `3d` | Flat birdseye view or an orbit view of the same layout |
| `groups` | A slider for how finely the notes are grouped, none at the far left, then a few broad groups, up to many small ones at the right. The words beside it say how many there are |
| `auto` | On: the graph picks how many groups fit it. Moving the slider turns it off; click it to go back |
| `clusters` | On: groups are boxes you go into. Off: every note at once, with the groups named over them. With `auto` on, that is about 14 groups when on and 9 when off |
| `find` | List the groups, or search the notes and go to one |

The mini graph in the sidebar draws the brain modes, `clusters` and `local` as icons to keep its bar short: three bubbles for `clusters`, a crosshair for `local`. Hover an icon to see what it does. Its `clusters` is its own, on to begin with: on draws up to nine plain clusters, picked by the graph, with the open note marked over them as `@ Bread`; off draws every note.

The `3rd` and `both` modes exist only while the daemon is enabled (`daemon.enabled` in `.settings`). With the daemon off the mode switcher is hidden and the graph shows the vault alone.

The `2d`/`3d` choice, the two `clusters` toggles and the slider's place are remembered per browser, not written to `.settings`, so changing them never rewrites your settings file.

### Zoom into a group

```
+-- kitchen 25 ---------------------+
|  +-- Bread 7 ---+                 |
|  | o Focaccia   |   +-- Miso 3 -+ |
|  | . Oven notes |---| . Koji    | |
|  +--------------+   +-----------+ |
+-----------------------------------+
```

The groups are one map of boxes inside boxes. Turn the mouse wheel over a box and it grows without a break: a list of what is in it, then its smaller groups as boxes of their own, then theirs, down to the notes. Several layers are on screen at once. Turn the wheel back to come out again, and drag to move. Zooming in keeps what is under the pointer near it, and between two boxes leads to the nearest one.

A click on a box, or on a group listed in one, flies there. Opening a note leaves the map where it is, so going back to the graph finds the same place. The boxes you are in stand in the toolbar as a path, `all groups / kitchen / Bread`: click any step to fly back to it. A group of 40 notes or fewer, or one that does not divide, opens into its notes. More of their names join as you come closer, and a click opens the note.

- A line joins two boxes whose notes link. The strongest are drawn; hover a box to see all of its own.
- `loose notes` holds the notes in no group of three or more.
- A list with a `+` names smaller groups and their number of notes, and one with `.`, `o` or `@` names the best linked notes. `3 more` counts the groups with no line.
- A box with no room for a list is its name alone, `[ kitchen 25 ]`.
- A full pane has up to 14 boxes side by side, a small one as few as four. When the slider asks for more groups than that, they are inside the broader boxes. Groups that belong to no broader one share a box with the loose notes when there are too many of them.
- A group with more than 300 notes in view draws the best linked 300; the rest come out as you zoom in.

The slider regroups the graph as you move it, and the groups take their new names at once. Inside a group it sets how finely that group is divided; among notes there is nothing to divide and the slider is away. At 0 there are no groups: every note stands on its own in one of five colours, which stays the same from one open to the next. The mini graph and a graph inside a note do not follow the slider.

### The first open of a vault

A vault's first graph appears at a rough placement within a second, and the status line under it ends in `laying out`. The final layout takes seconds on a large vault; when it is ready the graph glides from the rough placement into it and `laying out` goes away. Later opens draw the final layout at once from the cache. A change that moves many notes at a time, such as a large import, shows the same rough placement while it re-settles.

A new note appears in the graph as soon as it is saved, in a small vault or a large one: its node starts where its links are (at the centre when it has none) and glides to its settled place a moment later, while `laying out` shows. Every other node stays where it was.

## The three brains

The graph draws up to two sources, called brains. The 2nd brain is your vault: notes, tags and the links between them. The 3rd brain is the daemon's memory graph at `<vault>/.daemon/memory`. Until the daemon writes its first memory that folder does not exist, and the graph draws the vault alone. The `both` mode draws the union, joined by `about` edges from a memory to the vault note it links.

| Mode | Shows |
|---|---|
| `2nd` | Notes and tags |
| `3rd` | Memory notes only |
| `both` | Everything, plus `about` edges |

Each brain mode has its own layout, so a memory linked to a vault note does not sit stranded far from its own cluster when the vault is hidden.

## Show only the open note's neighbourhood

`local` is a lens over the mini graph in the sidebar, not a brain mode. It narrows whichever brain is selected to the note you have open and everything one link away, in either direction, and the selected brain stays selected. Click the crosshair icon (`local`) at the top of the mini graph to turn it on and click it again to turn it off. Switching brains while it is on keeps it on.

| Brain | `local` shows |
|---|---|
| `2nd` | The open note and the notes and tags one link away |
| `3rd` | The open note and the memories about it |
| `both` | The open note and every neighbour of either kind |

The `graph-local` command (**Graph: Local (open note)**) turns the same lens on or off; a toolbar button bound to it draws as on while the lens is on. If you promote the mini graph to a full pane while `local` is on, the lens turns off. With no note open, `local` shows an empty graph.

## Zoom, pan and keys

On the map of groups the zoom is continuous: the wheel follows your hand, the status line reads 100% with the whole map in view and counts up as you go in (300% is three times as large), `Z` flies to the box under the pointer, or to the whole map when there is none, and `Escape` flies back to the whole map. The rest of this section is the graph with every note at once, and the mini graph.

Zoom changes resolution, not size. The status line counts up from 100%, the whole graph in view, just as on the map. Fitted, the graph fills the grid with a small margin: in 2D its bounding box fills each axis, in 3D its bounding radius fills the shorter one. In a full graph pane the fit also keeps every note and its name clear of the status line along the bottom. At the closest zoom every note is individually distinguishable. The mouse wheel steps the zoom in ten notches from one end to the other and the view glides to each stop; a glyph is the same size on screen at every zoom. Each wheel click is one notch, however far the device reports it scrolled. A trackpad swipe steps once as it starts and then once per notch of travel. In 2D the point under the cursor lands back under it at every stop.

| Input | Effect |
|---|---|
| Wheel | Zoom one notch per click, anchored on the cursor in 2D |
| `=` or `+` / `-` | Zoom in / out one step, centered |
| Drag | Pan in 2D, orbit in 3D (a press under 5 px is a click) |
| `Z` | Frame the hovered node and its neighbours, or reset the camera when nothing is hovered |
| `Escape` | Reset the camera to the whole-graph view |

These are the `graph-zoom-in`, `graph-zoom-out`, `graph-focus-node` and `graph-reset-view` entries in the keybinding catalog, so you can rebind them; see [keybindings](../settings/keybindings.md). In 3D the graph spins slowly while it has 350 nodes or fewer and you have not grabbed the camera (see `graph.spin` below).

## Labels and clusters

With `clusters` off in 2D, each group's name stands over its notes in bold, beside the note it is named for when there is one. The notes' own names join as you zoom in; a group of 60 notes or fewer shows them from the start. Names that would collide are dropped rather than overprinted, those of a group you picked too, in 2D and 3D.

In 3D, `clusters` on shows the group names first and the biggest hubs' note names as you zoom in, and `clusters` off names notes only. The mini graph draws each group as one mass of characters with its name, and the notes in it once you zoom in. Note names carry no `[[ ]]` and clip at 28 characters with `…`.

A cluster's name is the word that best describes that cluster against the rest of the vault: a note many of its members link to, a tag most of them carry, a title's main part before its subtitle, or the folder they sit in. A tag on notes all over the vault loses to a title that covers the same notes and little else, so a book's quotes are named for the book, not `#quote`. No two clusters at one level of the slider share a name, and a merged cluster further out takes a broader name than the clusters inside it unless one of them makes up most of it. A cluster of one note is named by that note.

Set `graph.clusterNames: ai` in `.settings` to have the chat provider write the names instead. The provider reads only the titles of notes AI may see ([visibility](../vault/visibility.md)), never note text or tags. Names are written in the background the first time the graph is built, and the computed name shows until a cluster's ai name is ready. An ai name stays until that cluster's notes change. If the chat provider is not installed, the computed names stay with no error, and the graph does not ask again until the server restarts.

```bash
bismuth graph names          # every cluster's name, broadest level first
bismuth graph names --ai     # write ai names now for clusters that have none
```

Past 200 notes the flat field is quieted: glyph weight follows degree rank (about the top 2% are `@`, the next 25% are `o`), edges into a hub fade, and edges thin out as screen density rises.

## Find a note in the graph

The `find` button opens a list of the groups in the box you are in. Hover one to pick it out; click it to move to it until it fills the pane beside the list, or all of a pane the list covers half of: to its box on the map of groups, however deep inside other boxes, and to its notes, kept lit, where every note shows at once and in 3D. Type to search every note by name, and by the group or folder it is in (case-insensitive substring); the closest names come first. The arrow keys and hover preview a note by lighting its name, or the box that holds it. Enter or a click flies to the note and opens it. Escape closes the list.

The Cmd+O switcher also lights its whole result set in the graph while it is open.

## Settings that affect the graph

These `graph` keys in `.settings` change what you see; each has a row in [the settings reference](../settings/reference.md#graph).

| Key | Type | Default | Effect |
|---|---|---|---|
| `graph.gradient` | boolean | `false` | Phosphor glow behind dense regions plus a darkened vignette at the edges |
| `graph.spin` | boolean | `true` | Idle rotation in 3D |
| `graph.spinSpeed` | number | `0.0015` | Idle rotation speed in radians per frame |
| `graph.showGraphLabels` | boolean | `true` | Master switch for in-scene labels |
| `graph.graphLabelHubCount` | number | `10` | Top-degree nodes that always get a label |
| `graph.showFps` | boolean | `false` | Frame-rate counter on the graph |
| `graph.backgroundNoise` | boolean | `false` | Faint ASCII noise texture under the field |
| `graph.clusterNames` | `computed` or `ai` | `computed` | Who names the clusters: computed from the vault, or written by the chat provider |

With `graph.gradient` off, the glow canvas and the vignette are not mounted at all. The boxes have no glow. The glow takes its colour from the theme's `--accent` token, tinted per community.

## Hide notes from the graph

The `graph.exclude` key in `.settings` lists notes and folders the graph leaves out, such as summary or index notes kept for search and recall rather than for connections:

```yaml
graph:
  exclude:
    - user-profile
    - notes/index
    - journal/
```

Right-click a note, folder, image or PDF in the file tree, or a file's tab, and pick **Hide from Graph** to add it to the list; the same row reads **Show in Graph** on a hidden item and takes it off again. The menu writes the item's path, so it hides only that item. Showing an item removes every entry that names it, a bare name included. An item inside a hidden folder shows a disabled **Hidden from Graph by '*folder*/'** row instead: show the folder to bring it back.

- A bare name hides every note with that name, in the vault and in the 3rd brain, the way a bare `[[Note]]` names a note. A path such as `notes/index` hides only the note at that path. A trailing `.md` is ignored.
- A path ending in `/`, such as `journal/`, hides every note under that folder at any depth. Without the `/`, `journal` is a bare name and hides only notes named `journal`.
- An image or PDF is in the graph through its companion note, the one that holds its tags, so `scans/paper.pdf` hides it. Sheets, bases and drawings are never graph nodes, so their menus carry no graph row.
- A hidden note has no node and no edges in any mode (`2nd`, `3rd`, `both`, `local`), `about` edges included. A tag whose only notes are hidden goes with them.
- Hiding is display-only. The note stays in the vault or memory, its `[[links]]` stay in the text, and search, recall, backlinks, the daemon and chat still see it.
- Names match exactly, with no globs or patterns, so a misspelt name hides nothing and raises no error.
- An edit to the list redraws the open graph.

## Embed a graph in a note

A ` ```graph ` fence in a note draws a small hand-authored graph with the same renderer, labelling every node. Its syntax lives in [the graph block page](../editor/graph-block.md).

## How it works

Backend modules in `core/src/` build the graph, lay it out and cache the layout. `AsciiGraphRenderer` in `app/src/graph/` only rescales those positions and draws them. The browser never runs a force simulation for the vault graph.

### Data types

Every consumer works with `GraphNode`, `GraphEdge`, `GraphData` and `ViewLayout` from `core/src/graph.ts`.

| `GraphNode` field | Type | Notes |
|---|---|---|
| `id` | `string` | Note: vault-relative path without `.md`. Tag: `tag:<name>`. Memory: `mem:<relative path>` |
| `label` | `string` | Display name; a tag is `#<name>` |
| `kind` | `NodeKind` | See node kinds below |
| `folder` | `string?` | Note nodes: top-level folder, or `(root)` for a file at the vault root |
| `position`, `position2d` | `[x,y,z]`, `[x,y]` | Layout coordinates attached by the backend |
| `community`, `communityLabel` | `number`, `string` | Finest Louvain community and its name |
| `communityPath`, `communityPathLabels` | `number[]`, `string[]` | Nested communities, coarsest to finest; last element equals `community` |
| `daemon` | `DaemonVizState?` | Cron and process nodes only |

`GraphData` is `{ nodes, edges, views? }`. `views.second` and `views.third` are `ViewLayout` records (`pos3d`, `pos2d` keyed by node id) for the brain subsets. Each level of `communityPath` is one stop of the slider: `detailTargets()` in `core/src/community.ts` asks for 4 groups at the first and one per 10 linked notes at the last, with up to seven stops at least 1.6 times apart, and `stampCommunities()` in `engine.ts` cuts the Louvain hierarchy there.

### Groups and the slider

`graph/groupNest.ts` holds the nesting as pure functions over `communityPath`. A step into a group is `{level, hub, shown?}`, named by the group's best linked note and not by its community number, so it survives a rebuild of the graph. `viewOf()` turns the steps into what is on screen: the group's nodes, the level that divides them (the first with four groups or more) and the groups themselves, or `null` when the notes are shown. `createGraphScope()` in `graph/graphScope.ts` keeps the steps for one `GraphView` and gives the renderer `graphAtLevel()`: those nodes and edges with only the one level on each node.

`graphDetail` in `graph/graphLayers.ts` stores the slider's place as a share of its length, since a growing vault gains stops. It is `null` on `auto`, where `autoLevel()` takes the level nearest the number wanted, and `'none'` at 0, where `graphAlone()` gives each note a hue from its id and no group. `levelFor()` reads the place, and moves on to the first level with more than one group. `auto` pressed inside a group whose level comes from the slider outside it is kept as `OWN_PICK`.

`boxesFor()` turns the pane's size into how many boxes it has room for. When the slider's level holds more groups, `viewOf()` draws the boxes at a broader `boxLevel`, and `innerGroups()` gives each box the groups it lists. Every group in a box takes the box's hue, and `stepInto()` keeps the slider's level when such a box is opened.

`GroupMap.tsx` draws the map in the DOM over the canvas, and the renderer is paused behind it. `buildMap()` in `graph/nestedMap.ts` gives every group a place inside the group that holds it, in px of the pane at rest, worked out the first time it is asked for: near the median place of its notes on the 2D layout, sized by its share of the notes, pushed clear of its neighbours (`placeBoxes()`). `insideOf()` says what a box shows for the room it has: its name, a list, or what is in it. `MapBox.tsx` draws one box, `MapInside.tsx` the boxes and lines in an open one, `MapNotes.tsx` the notes of a group. `cutLine()` in `graph/cutLine.ts` stops each line at the boxes and names in its way, so nothing crosses the text in [transparent mode](../settings/themes.md#see-the-desktop-through-the-window), where no box has a ground.

The camera is `{x, y, z}` in `graph/mapCamera.ts`. A wheel turn sets a goal and the camera glides to it (`between()`), with the point under the pointer kept still; a click flies in 420 ms. `towards()` leads the wheel off bare ground, `closest()` stops it once a group's notes are apart, and `placeOf()` finds a group picked in `find`: its own box, or the place of its notes in the smallest box that holds them. `cameraIn()` and `cameraOver()` take the px the list covers, and `frameSubset()` of the field's renderer does the same in 2D and 3D, measuring the notes and their names through the camera. `boxInView()` names the box the camera is in, which sets the path and what the slider regroups. A box larger than the pane keeps its name at the pane's top (`pinned()` in `MapBox.tsx`). When the map is rebuilt, `carry()` keeps that box where it was. With reduced motion every move is a jump.

### Cluster names

`nameClusters()` in `core/src/clusterNames.ts` names every community at every level, called from `detectCommunityHierarchy()` in `community.ts`. Each candidate (a node, a title's main part from `mainTitle()`, a folder prefix) has carriers: a node carries itself and every node linking to it, a folder every note inside it. A note's folder is the full folder in its id (`clusterNameNode()`), not the graph's top-level `folder`. A candidate scores `2·|carriers ∩ C| / (|C| + |carriers|)` against community `C`, and every (community, candidate) pair is assigned greedily, highest score first, skipping a name taken at that level or by a nested community that is not the same group (each nesting step keeping more than half the larger community).

Under `graph.clusterNames: ai`, `createClusterNamesJob()` in `core/src/server/clusterNamesJob.ts` puts stored names on each built graph and starts one background `nameClustersWithAi()` run (`core/src/clusterNamesAi.ts`) for clusters without one, then republishes the graph. Names are keyed by a hash of the cluster's sorted node ids and stored in `~/.bismuth/cache/cluster-names/<vault key>.json`; a cluster whose run failed is not retried until the server restarts.

### Node and edge kinds

The live knowledge graph produces three node kinds and four edge kinds.

| Node kind | Built by | Id |
|---|---|---|
| `note` | `buildVaultGraph()` in `vault.ts` | path without `.md` |
| `tag` | `buildVaultGraph()` | `tag:<name>` |
| `memory` | `buildMemoryGraph()` in `memory.ts` | `mem:<relative path>` |

| Edge kind | From to | Meaning |
|---|---|---|
| `link` | note to note, memory to memory | A `[[wikilink]]` whose target exists. A path-qualified `[[folder/Note]]` wins over a basename match |
| `tag` | note to tag | The note carries the tag in frontmatter or body |
| `about` | memory to note | A memory's wikilink resolved against vault notes (`engine.ts`) |

`mergeGraphs()` keeps the first node seen for a duplicate id and keeps every edge, so two memories that link the same note both produce an `about` edge. `SECOND_BRAIN_KINDS` (`note`, `tag`) and `THIRD_BRAIN_KINDS` (`memory`) define the brain subsets.

The `agent`, `self`, `message` and `open` kinds are defined in `graph.ts` and nothing in the live graph produces them. `SELF_NODE_ID` (`::you`) is built by hand only in the first-run intro graph (`app/src/intro/vaultIntroGraph.ts`), and `AsciiGraphRenderer` draws a `self` node as `@` in the plain foreground colour.

### Build pipeline

```
buildVaultGraph()   buildMemoryGraph()
        \             /
         buildGraph()          engine.ts: about edges, mergeGraphs, graph.exclude, stampCommunities (Louvain)
              |
         attachLayout()        layout-cache.ts: position / position2d on every node
              |
         GET /graph            routes/graph.ts, filtered by visibility
              |
         selectDisplayGraph()  app/src/graph/displayGraph.ts: pick the mode's subgraph
              |
         AsciiGraphRenderer
```

The file tree's menu (`FileTree.tsx`, which a file tab's menu reuses) toggles a note, folder, image or PDF through `graphHidden()`, `hideInGraph()` and `showInGraph()` and the settings store. `buildGraph()` drops the notes `graph.exclude` names (`excludeFromGraph()` in `graphExclude.ts`, reading `.settings` through `FileAccess` so the mobile backend runs it too) before communities are stamped, so a hidden note shapes neither clusters nor layout. `GET /graph` and `bismuth graph` both go through it; the vault map (`vaultMap.ts`) calls `buildVaultGraph()` directly and still sees every note.

`GET /graph` returns the full `both` graph. The 2nd and 3rd brain modes filter it in the browser with `subgraphByKinds()` and swap in that brain's `ViewLayout`. `views` is included on `/graph` only after it has been computed; `GET /graph/views` computes and caches it, and the frontend uses full-graph positions until it arrives. No mode adds a `self` node.

The `local` mode runs entirely in the browser. `localSubgraph(g, centerId, depth = 1)` keeps the open note and every node within one hop over edges in both directions. It strips community fields from the survivors, so a dozen notes are not coloured by the whole vault's structure. `GraphView.tsx` then re-lays the neighbourhood out in the main thread with `computeLayout()` (120 refine ticks, 3D first and 2D seeded from it). `localLayoutInput()` re-attaches each node's community to the layout input only, so a neighbour in the focused note's community settles closer. `showLodMasses` is forced off in `local`.

### Layout algorithm

`core/src/layout.ts` runs two stages.

1. PivotMDS seeds a deterministic global placement. It picks pivot nodes by a max-min sweep, runs BFS from each, double-centres the distance matrix, finds the top eigenvectors by power iteration, and scales the result to an RMS radius of 100 with a tiny seeded jitter.
2. A `d3-force-3d` refinement settles the seed. Link attraction is LinLog by default (`energyModel: "linlog"`) and many-body repulsion scales with `degree + 1` (`degreeRepulsion: true`).

Key `DEFAULTS` in `layout.ts`:

| Option | Default | Effect |
|---|---|---|
| `numPivots` | `50` | PivotMDS pivot count |
| `refineTicks` | `150` | Force ticks for a direct `computeLayout()` call |
| `repulsion` | `-7` | Many-body strength |
| `linkDistance` | `5` | Base link rest length (spring model only) |
| `centering` | `0.13` | Pull toward the origin |
| `communityForces` | `true` | Enables the community-aware forces below |
| `communityIntraLink` / `communityInterLink` | `1.8` / `0.2` | Link strength multipliers inside and between communities |
| `communityGravity` | `0.6` | Per-tick pull toward the node's community centroid |
| `communitySeparation` | `0.85` | Community-level collide strength, pushing groups apart |
| `communityLevelDecay` | `0.4` | Falloff per ancestor level for nested forces. Levels whose group counts are within 2.5 times of each other pull once, not twice |
| `virtualLinkStrength` / `virtualAnchors` | `1.2` / `4` | Tethers that reel stray components into the main mass |

`communityIntraDist`, `communityInterDist` and `virtualDistMult` only take effect when `energyModel` is set to `"spring"`; LinLog has no rest length.

Three details shape the result:

- A small graph spreads out: the link distance is multiplied by `min(8, max(1, 400 / n))`, so a fresh vault is airy and a graph of 400 nodes or more is unchanged.
- Small disconnected components are tethered to anchors in the main mass by layout-only virtual links, so they do not drift to the edge. A component at or above `max(4, mainSize x 0.25)` is a real island and is left alone. Virtual links are never emitted as graph edges.
- Collision radius scales with degree and shrinks in 2D (`MODE_2D_COLLIDE_MULT = 0.65`) so link and community structure set local spacing.

The 2D layout is seeded from the 3D positions, which keeps the two geometrically aligned for the morph.

### Layout cache and warm starts

`core/src/layout-cache.ts` caches layouts in two tiers. A bounded in-memory map (`MEM_CACHE_MAX`, 16 entries) sits over JSON files in `~/.bismuth/layout-cache/<sig>.json`, keyed by `graphSig` (SHA-1 of the vault key, sorted node ids and sorted `from|to|kind` edge keys) and versioned by `CACHE_VERSION`. Override the directory with `BISMUTH_LAYOUT_CACHE_DIR`. The cache lives outside the vault so a write never triggers the file watcher.

Bump `CACHE_VERSION` whenever layout output changes, and bump `GRAPH_CACHE_KEY` in `app/src/App.tsx` in step with it. That key names the browser's last-rendered graph, which paints instantly on boot; a stale one paints old coordinates before the fresh fetch lands.

On a cache miss, `diffPlan(seed, graph)` (`core/src/layoutDiff.ts`) compares against the last layout kept for the vault and decides how much to compute.

| Edit | Compute |
|---|---|
| Delete a note | None; the seed minus the removed ids |
| Rename or move a note or folder | None, after `renameLayoutIds()` remaps the seed |
| Add or remove a link between two existing notes | Pinned settle of those two notes |
| Create a note | Pinned settle of the new notes |
| More than `max(25, 10%)` movable nodes | Full warm settle from the prior positions |
| No seed | Full settle from PivotMDS |

A pinned settle fixes every other node and runs `REFINE_TICKS_INCREMENTAL` (60) ticks. A full settle runs `REFINE_TICKS` (240).

A caller that passes `onSettled` to `attachLayout` (the server's graph cache does) never waits on a settle, full or pinned: a pinned settle still ticks the whole graph's forces, which takes seconds on a vault of a few thousand notes. `attachLayout` returns at once with a rough layout and `layoutPending: true` on the graph: PivotMDS with no force ticks, queued on the layout worker ahead of the settle, or with a seed the prior positions with each new node at the mean of its placed neighbours (`roughLayoutFrom()` in `layoutDiff.ts`). Only a diff that moves no node (a removal, a rename) and a cache hit come back settled at once. When the settle ends and is cached, `onSettled` fires; the server invalidates the graph and publishes a graph-dirty SSE event, and the refetch hits the cache. A graph read while a vault's settle runs is shown rough from that settle's layout and waits on the same settle, so a burst of edits during a first settle starts no second one. The app renders a `layoutPending` graph as rough (`GraphRenderer.render(g, rough)` keys it apart from the settled graph of the same structure, and `AsciiGraphRenderer` glides every node and LOD mass from its rough position to its settled one over `MODE_MORPH_MS` with the mode morph's ease), shows `laying out` in `GraphStatusLine`, and never writes it to the boot cache. The view warm-up skips a rough graph.

Cancellation is selective. Only a build that is cheap to redo (pinned or zero-compute) stops when its caller aborts, and a full settle always runs to completion because its seed makes every later build small. A build that predates a rename never writes a seed, guarded by a per-vault rename epoch.

The pure compute is `computeLayoutPair()` in `core/src/layoutCompute.ts`. `core/src/layoutRunner.ts` runs it in one persistent Bun Worker (`layoutWorker.ts`) so a long settle does not starve request handling. It falls back to in-process computing when there is no `Bun` global (the mobile backend), when `BISMUTH_LAYOUT_IN_PROCESS=1`, or when the worker cannot start. The compiled sidecar embeds the worker only because `app/scripts/build-core-sidecar.ts` lists `layoutWorker.ts` as a second entrypoint.

### Renderer

`AsciiGraphRenderer.ts` draws to a plain Canvas 2D context. It is the one renderer behind every host: the full-pane graph, the mini graph, the first-run intro, a ` ```live-graph ` block and the embedded ` ```graph ` block. Hosts hold it only as the `GraphRenderer` interface in `graphRenderer.ts`. Nodes and labels are glyphs snapped to grid cells, and edges are anti-aliased vector strokes beneath them. In 3D, depth is cued by glyph weight (`glyphTier()` in `asciiGrid.ts`: a far hub drops from `@` to `o`): nodes and edges draw at full alpha at every distance from the camera.

`render(g)` computes `structuralGraphSig()` and skips a rebuild when only coordinates changed. On a structural change, `respace.ts`'s `scaleToSpacing()` measures the median nearest-neighbour distance and applies one uniform scale so the cloud hits `RESPACE_TARGET_SPACING` (14). A uniform scale preserves order, and the renderer shares no spacing constants with the backend.

Zoom is resolution: `asciiGrid.ts` maps a percentage of the zoom range, 100 when fitted and 0 at the closest, to world units per cell (`ZOOM_STEP_PCT` = 10, `DEEPEST_WORLD_PER_CELL` for 0). The status line shows the scale instead, through `zoomFigure()` in `graph/mapCamera.ts`. The view glides to each stop with a time-based ease (`GLIDE_TAU_MS` = 110). The camera target glides with the same ease and snaps onto its goal once it is under `TARGET_EPS_PX` (half a pixel) away on screen, so a cursor-anchored step lands exactly. `onWheel` counts the first event of a wheel stream (no wheel event for `WHEEL_STREAM_GAP_MS`, 150 ms) as one notch, since a click's reported delta varies with device, acceleration, display scale and page zoom; the rest of the stream accumulates toward `WHEEL_NOTCH_PX` (120 px) per notch. In 3D a camera dolly is derived from resolution progress (`cameraModel.ts`), so one wheel notch both raises resolution and moves the camera.

The 100% fit is `fitScaleForBox()` in `graphFit.ts`: the 2D scale fills each screen axis to `FIT_FILL_FRACTION` of the layout's bounding-box half-extents. `GraphConfig.fitFloorPx` is the height of an overlay across the canvas floor, which `GraphView` sets to the status line's `--h-control`. The renderer holds back that height plus the 1.5 cells a node's glyph and name reach below its fitted position, less the padding under the grid, and centres the graph in the rest.

`GraphConfig.groupNames` with `showLodMasses: false` is the full pane's 2D field: every note at every zoom, the groups named in bold over them. A field of more than `NOTE_NAMES_MAX` (60) notes holds the notes' names back until `NOTE_NAMES_T` (0.08) of the zoom range.

Otherwise the zoom ladder has three bands, crossfaded by one continuous progress value `t`:

| Band | Draws |
|---|---|
| Far | Aggregate community masses, cluster names and aggregate connectors (`lod.ts`, gated by `GraphConfig.showLodMasses`) |
| Mid | Individual glyphs joined by a hub-to-hub backbone over the active community level (`backbone.ts`) |
| Near | Individual glyphs joined by their real edges |

A colour-tinted intra-cluster mesh draws beneath wherever glyphs are visible. Cluster names own the field below `FILE_LABEL_REVEAL_T` (0.75); file labels then crossfade in and reach a full budget near `FILE_LABEL_FULL_T` (0.94). A hovered, active, search-matched or neighbouring node always keeps its label. Labels are `fillText` with a ground-coloured `strokeText` halo, and `reserveLabelCells()` blanks glyphs under a label so nothing is drawn and then covered.

A 2D/3D flip animates over `MODE_MORPH_MS` (500) via `modeMorph.ts`, capturing every blended value from its live state when a transition starts. `pick()` hit-tests by grid cell within `HIT_RADIUS_CELLS` (2), and cell ownership is depth-ordered in 3D so the glyph a cell shows is the node a click there opens. Edges are thinned by a stable hash rank above `EDGE_BUDGET_2D` and `EDGE_BUDGET_3D` (6000 each).

The renderer pauses its animation loop while `document.visibilityState` is `hidden`, so a backgrounded browser tab samples a blank canvas.

The canvas backing store is sized from `devicePixelRatio` (capped at 2, and by `clampDprToCanvasArea()` in `graphFit.ts`). A ratio change fires no resize, and after sleep and wake WebKit can report a ratio of 1 for a moment. So the ratio is part of what `syncSize()` compares with the current box. It is re-checked when a `(resolution: Ndppx)` media query changes, on window `focus`, `pageshow` and `visibilitychange`, on a pointer move over the field, and on every frame. A backing store left at a stale ratio is rebuilt and repainted, and the field stays sharp.

### Atmosphere

`GraphAtmosphere.tsx` paints the density-field glow and vignette. The renderer builds a `DensityField` each dirty frame with `buildBloom()` in `densityField.ts` (a `FIELD_W x FIELD_H` grid of 64 x 40, a three-pass box blur, normalised to a peak of 1) and pushes it through a stable `BloomSink` object that `GraphView.tsx` owns. `GraphAtmosphere` registers one paint function on mount and replays `sink.last`, so a remount while the graph is at rest still paints. Cell alpha follows `v^4`, so only dense regions light up. Colour comes from `--accent` via `bloomColor.ts`; `tintTerritory()` mixes each community's colour in at `TERRITORY_TINT` (0.72) while keeping the base luma, so territory changes hue and never brightness.

### Daemon nodes and the CLI

The graph pane draws no daemon nodes. `buildDaemonGraph()` in `core/src/daemonGraph.ts` still builds a `GraphData` of one `daemon` hub (`::daemon`, labelled with the daemon's name), one `cron` node per `crons/*.md` file (`cron:<name>`), and one `process` node per `processes/*.md` file (`process:<name>`), joined by `supervises` edges. `bismuth daemon graph` prints it as JSON, and [the crons and services pages](../daemon/overview.md#the-inbox-crons-services-and-log-pages) read a separate snapshot (`GET /daemon/snapshot`).

Cron and process nodes carry a `daemon` field (`enabled`, `running`, `lastResult`, `lastFiredMs`, and `schedule` on crons). `nodeVisualState()` in `core/src/daemonViz.ts` maps only `enabled` and `running` to a visual:

| Condition | fill | border | opacity |
|---|---|---|---|
| Disabled (wins even if running) | `base` | `none` | `0.15` |
| Running | `palette` | `none` | `1` |
| Enabled and idle | `bg` | `palette` | `1` |

### Gotchas

- `mergeGraphs` keeps duplicate edges by design.
- Wikilink resolution is basename-first for `[[Note]]` and path-first for `[[folder/Note]]`. Two notes sharing a basename make a bare `[[Note]]` ambiguous.
- The layout cache is not in the vault. Writing inside the vault would trigger the file watcher and loop invalidate and rebuild.

Source: `core/src/graph.ts`, `core/src/vault.ts`, `core/src/memory.ts`, `core/src/engine.ts`, `core/src/graphExclude.ts`, `app/src/FileTree.tsx`, `core/src/community.ts`, `core/src/layout.ts`, `core/src/layout-cache.ts`, `core/src/layoutDiff.ts`, `core/src/layoutCompute.ts`, `core/src/layoutRunner.ts`, `core/src/routes/graph.ts`, `core/src/daemonGraph.ts`, `core/src/daemonViz.ts`, `app/src/GraphView.tsx`, `app/src/commands.ts`, `app/src/graph/AsciiGraphRenderer.ts`, `app/src/graph/graphRenderer.ts`, `app/src/graph/displayGraph.ts`, `app/src/graph/graphLayers.ts`, `app/src/graph/groupNest.ts`, `app/src/graph/graphScope.ts`, `app/src/graph/nestedMap.ts`, `app/src/graph/mapCamera.ts`, `app/src/graph/GroupMap.tsx`, `app/src/graph/MapInside.tsx`, `app/src/graph/MapBox.tsx`, `app/src/graph/MapNotes.tsx`, `app/src/graph/respace.ts`, `app/src/graph/asciiGrid.ts`, `app/src/graph/cameraModel.ts`, `app/src/graph/modeMorph.ts`, `app/src/graph/backbone.ts`, `app/src/graph/lod.ts`, `app/src/graph/labelSelection.ts`, `app/src/graph/flatField.ts`, `app/src/graph/GraphAtmosphere.tsx`, `app/src/graph/densityField.ts`, `app/src/graph/bloomColor.ts`, `app/src/graph/localLayoutInput.ts`
