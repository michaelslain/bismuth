// Server-level `instructions` (mcp/src/server.ts's `new Server(_, { instructions })`) — text the
// client reads BEFORE ever calling a tool, so it's the highest-leverage spot for guidance an agent
// must act on without being asked: the one tagging mistake agents keep making (writing a brand-new
// note that just embeds an image/PDF, `![[paper.pdf]]`, to hold its tags, instead of using the
// binary's real, hidden companion note), and the GUIDES to read before a task — this is the
// trigger that replaced shipping them as Claude Code skills, and unlike a skill it reaches every
// backend that reads MCP instructions. A plain exported string (not inlined in server.ts) so it's
// unit-testable and its size stays pinned — every session on the machine loads this, so it stays
// terse on purpose.
export const SERVER_INSTRUCTIONS =
    'Bismuth is driven by its `bismuth` CLI, which owns every feature. With a shell, run ' +
    '`bismuth <command>` (also at $BISMUTH_CLI); without one, call bismuth_cli with the same ' +
    'arguments. In a vault that hides notes the daemon\'s shell cannot reach the app: call ' +
    'bismuth_cli for `app` commands. Inside a vault no --vault is needed. `bismuth --help` lists commands, `bismuth ' +
    '<group> --help` one group or command, `bismuth docs search <words>` and `bismuth docs read <page>` the ' +
    'docs. Never run anything inside Bismuth.app: that binary is the app and opens a second window. ' +
    'EVERY time you create, edit or debug a Bismuth base (a `.base.jsonl` file, a `type: base` note, or a ```query ' +
    'block), first run `bismuth docs read bases/authoring.md`, then bases/authoring/<layout>.md ' +
    'for the layout you are writing. Asked when something is (a class, quiz, exam) or planning the ' +
    "user's day, you can check the calendar rather than ask or guess: `bismuth calendar bases` finds it; " +
    '`bismuth calendar day <base> <date>`, `range`, `search`, `add` and `move` read and change events ' +
    '(calendar/overview.md), never grep or edit the file. ' +
    'You can read a PDF by opening it with your file-reading tool, which sees each page; pdftotext ' +
    'garbles math and tables. ' +
    'Before saying what the app does (what a quit, update or setting keeps), you can check ' +
    '`bismuth docs search <words>`. ' +
    'Converting a vault from Obsidian: run ' +
    '`bismuth import obsidian <folder>`, then read guides/converting-obsidian-to-bismuth.md to ' +
    'handle its report. Converting a vault to Obsidian: first read ' +
    'guides/converting-bismuth-to-obsidian.md. ' +
    'Making a colour theme: first read guides/custom-themes.md. ' +
    'Making a mod (a command, toolbar control, page, sidebar widget or note hook the ' +
    'app does not have): first read guides/mods.md, then check it with bismuth mod check <id>. ' +
    'Adding a button: first read editor/buttons.md. ' +
    'Graphs: ```vega-lite, in notes and chat (editor/markdown.md); `bismuth plot ' +
    'check <note>` finds broken. Making a page or dashboard in a note: ' +
    'first read editor/page-authoring.md, then run `bismuth note check <note>`. HTML to PDF: `bismuth render pdf <page.html>`, never Chrome directly. ' +
    'Asked about a past conversation ("yesterday", "last time", "what we talked about"): run ' +
    '`bismuth history [words] --on <date>` first; memory holds distilled facts, not what was ' +
    'said, and session logs are not in the vault or .daemon/logs. ' +
    'A question spanning many notes or weeks: `bismuth ask "<question>"` can answer it with sources. ' +
    "Asked about the user's tasks, deadlines or what is due: run `bismuth task list --query " +
    "'not done and due before <date>'` and read the descriptions, never grep for the user's " +
    'wording; tasks live in any note and a task names its deliverable, not its project ' +
    '(tasks/syntax.md). ' +
    'An image or PDF keeps its tags/properties in its companion ' +
    'note <file>.<ext>.md (e.g. paper.pdf.md), a hidden file the app opens as the binary itself. ' +
    'To tag or set a property on a binary, run `bismuth prop set <file.pdf> tags \'["a","b"]\'` ' +
    '(creates the companion if needed) — NEVER create a separate <name>.md that just embeds the ' +
    'file (e.g. `![[paper.pdf]]`) to hold tags; that makes a duplicate note, not a companion. ' +
    'See vault/frontmatter.md for more. Asked about what the user highlighted or marked in a PDF, ' +
    'image or epub: run `bismuth highlights <file.pdf>` (epubs by chapter); a PDF holds its highlights as standard annotations. ' +
    'Handwriting (notes, drawings, `<file>.<ext>.draw`): `bismuth ink <file>`. Asked what is hidden or off-limits to AI: run `bismuth ' +
    'settings deny-list`, never grep; an agent gets only a count by design, so give it and have ' +
    'the user run it for paths (vault/visibility.md). If Bismuth misbehaves after an update (missing CLI, stale MCP, ' +
    'daemon not running), run `bismuth doctor` first. ' +
    'To open a file in the app: `bismuth app open <vault-relative path>`. ' +
    'Asked what slide or page the user is on, or to zoom a PDF or image: `bismuth app tabs` lists panes ' +
    'with page and zoom; `bismuth app zoom --pane <leafId> --in|--out|--fit|--to <pct>`. ' +
    "Transcribing a book's pages, a handwritten scan or a page of math: first read vault/transcription.md. " +
    'In a Bismuth vault, when your session context holds no `# Vault map` section inside a `<bismuth-memory>` block, ' +
    'run `bismuth brain` once at the start; `bismuth map --around <note>` shows where a note sits ' +
    'before reorganising or linking it.'
