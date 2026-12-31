// core/src/schema/settingsAbout.ts
// What each setting does, in a few plain words, for the places that show one line per setting: the
// `.settings` editor's find bar and completion, and `bismuth settings find`. The schema's own `doc` holds
// the whole story. Design tokens and keybindings have short docs already and are not listed here.

/** Setting id -> what it does. Lowercase, no full stop, at most 60 characters. */
export const SETTING_ABOUT: Record<string, string> = {
    'appearance.theme': 'the colors of the whole app',
    'appearance.icon': 'the logo the app and its icon use',
    'appearance.uiFont': 'the font of menus, tabs, buttons and code',
    'appearance.proseFont': 'the font your notes are written in',
    'appearance.textSize': 'every text size together, in percent',
    'appearance.editorFontSize': 'size of the text in your notes',
    'appearance.sidebarWidth': 'how wide the sidebar is, in pixels',
    'appearance.sidebarGraphHeight':
        'how tall the small graph in the sidebar is, in pixels',
    'appearance.tabRailWidth': 'how wide the open tab list is, in pixels',
    'appearance.pdfBookmarksWidth':
        'how wide the bookmarks column of a pdf is, in pixels',
    'appearance.uiFontSize': 'size of the sidebar, tabs and menus',
    'appearance.monoScale': 'shrinks the code font, 1 for full size',
    'appearance.iconSize': 'size of every icon, in pixels',
    'appearance.cursorWidth': 'how thick the text cursor is, in pixels',
    'appearance.cursorGlideMs':
        'time the cursor takes to slide, in milliseconds',
    'appearance.cursorBlinkSeconds': 'time for one cursor blink, in seconds',
    'appearance.transparentMode': 'see your desktop through the window, in the desktop app',
    'appearance.transparency': 'how much of the desktop shows through, in percent',
    'appearance.transparencyBlur': 'how blurred the desktop behind is, the number is mac only',
    'appearance.pdfDarkMode': 'show pdfs dark unless you set one yourself',

    'graph.spin': 'slowly turn the graph when you leave it alone',
    'graph.showFps': 'show how smoothly the graph is drawing',
    'graph.spinSpeed': 'how fast the graph turns on its own',
    'graph.showGraphLabels': 'show names on the graph',
    'graph.graphLabelHubCount':
        'how many of the most linked notes always show a name',
    'graph.mapDefaultZoom': 'zoom of a map view when it cannot fit its markers',
    'graph.refreshDebounceMs':
        'wait after edits to redraw the graph, in milliseconds',
    'graph.backgroundNoise': 'faint speckle texture behind the graph',
    'graph.gradient': 'glow behind busy areas and dark edges on the graph',
    'graph.exclude': 'notes and folders left out of the graph',
    'graph.clusterNames':
        'whether ai or your own tags and links name graph groups',

    'editor.livePreview': 'show formatting as you type',
    'editor.lineNumbers': 'number the lines, and let ai chats point to them',
    'editor.lineWrapping': 'wrap long lines to fit the pane',
    'editor.spellcheck': 'underline spelling mistakes in your notes',
    'editor.aiLines': 'underline the lines ai wrote in your notes',
    'editor.findAsksAi': 'enter on a find with no match asks ai about it',
    'editor.grammarCheck': 'underline grammar and style mistakes in your notes',
    'editor.noteEmbed': 'how a note shown inside another is set off',
    'editor.autoSaveDelay': 'pause in typing before saving, in milliseconds',
    'editor.lineHeight': 'space between lines in your notes',
    'editor.mathMacros': 'your own math shortcuts, usable in every note',
    'editor.wrapSelection': 'typing a symbol with text selected surrounds it',
    'editor.wrapSelectionChars':
        'the symbols that surround selected text when typed',

    'vault.backupOnSave': 'keep a restorable copy each time you save',

    'attachments.folder': 'where pasted and dropped files are saved',
    'attachments.onDrop': 'copy a dragged-in file, or only point to it',
    'attachments.naming':
        'name given to pasted images, {timestamp} is the time',

    'calendar.defaultView': 'whether a calendar opens on month, week or day',
    'calendar.weekStartsOnMonday': 'start the week on Monday',
    'calendar.militaryTime': 'use the 24-hour clock',
    'calendar.monthCellMinHeight':
        'shortest a day box gets in month view, in pixels',
    'calendar.timeGutterWidth': 'width of the hour column, in pixels',
    'calendar.defaultCategoryColor':
        'color a new event category starts with, as a hex code',

    'googleCalendar.enabled': 'old sync switch, now set on each calendar',
    'googleCalendar.calendarId':
        'old google calendar choice, now set on each calendar',
    'googleCalendar.basePath':
        'old choice of calendar to sync, now set on each one',
    'googleCalendar.conflictPolicy':
        'which side wins when an event changed in both places',
    'googleCalendar.syncIntervalMinutes':
        'how often google calendars sync, in minutes',
    'googleCalendar.timeZone':
        "time zone sent to google, empty for your computer's",

    'ui.paletteTopOffset': 'how far down the command palette opens, auto for the middle',
    'ui.paneDividerWidth': 'how wide the drag area between panes is, in pixels',
    'ui.cardGridMinWidth': 'narrowest a card gets in cards view, in pixels',
    'ui.kanbanColumnMinWidth': 'narrowest a board column gets, in pixels',
    'ui.kanbanColumnMaxWidth': 'widest a board column gets, in pixels',
    'ui.mapMinHeight': 'shortest a map view gets, in pixels',
    'ui.tableMinColWidth': 'narrowest a table column can be dragged, in pixels',

    'layout.sidebarSide': 'which edge the sidebar sits on',
    'layout.tabRailSide': 'which edge the tab list sits on',
    'layout.sidebar': 'which parts the sidebar shows, from top to bottom',
    'layout.statusBar': 'show the status bar along the bottom',
    'layout.closeTabsAfterDays': 'days until an unused tab closes by itself, 0 for never',

    'server.fileWatchDebounceMs':
        'wait after files change to reload, in milliseconds',
    'server.sseHeartbeatMs': 'how often live updates check in, in milliseconds',

    'agents.fullAuto': 'let agents do anything without asking you',
    'agents.lockSettings': 'stop agents from changing your settings',

    'daemon.enabled': 'turn on the background assistant for this vault',
    'daemon.inboxRetentionDays': 'days a finished inbox page stays listed',
    'daemon.keepLogs': "keep all of the assistant's logs for good",
    'daemon.notifications':
        'desktop alerts when the assistant sends you a page',
    'daemon.openNewPages': 'open new inbox pages as soon as they arrive',
    'daemon.saveSessions':
        'save your agent chats as notes the assistant remembers',
    'daemon.backend': 'which ai tool runs the background assistant',
    'daemon.inheritUserMcp':
        'let the assistant use your own Claude tools and plugins',
    'daemon.email.enabled':
        'get inbox pages by email and answer them by replying',
    'daemon.email.address': 'email to this address becomes a new inbox page',
    'daemon.recall.enabled': 'hand related memories to ai agents on their own',
    'daemon.recall.midTurn': 'also look up memories while an agent is working',
    'daemon.recall.files': 'also hand agents notes and files that match',
    'daemon.recall.chats': 'also point agents to past chats that match',
    'daemon.recall.docs': 'also point agents to bismuth help pages that match',

    'embeddings.enabled':
        'search by meaning, using more memory on this computer',
    'embeddings.describeImages':
        'ai describes your images so search can find them',

    'transcription.auto': 'read text off pages that have none, without asking',
    'transcription.engine': 'what reads the text off a page',
    'transcription.math': 'what to do with pages that look like math',
    'transcription.provider': 'which ai tool reads pages when ai does it',
    'transcription.model': 'ai model that reads pages, empty for the usual one',

    'pdfMerge.method': 'how pages are matched when merging a newer pdf',
    'pdfMerge.provider': 'which ai tool matches pdf pages when ai does it',
    'pdfMerge.model': 'ai model that matches pages, empty for the usual one',

    'voice.language': 'language you dictate in, like en or es, or auto',

    'reader.textScale': "text size in a book's text mode, 1 is normal",

    'app.openAtLogin': 'open bismuth when you log in to your Mac',
    'app.menuBarIcon':
        'icon in the menu bar or tray that keeps bismuth running',

    'jot.note': 'the note that bismuth jots are added to',
    'jot.dateTime': 'save the date and time with each jot',
    'jot.separateNotes': 'save each jot as its own note in the jot folder',
    'jot.folder': 'folder where jots saved as their own notes go',

    'update.autoUpdate': 'install updates and restart on their own',

    'chat.provider': 'which ai tool new chats use',
    'chat.presets': 'your saved sets of ai tool, model and effort',
    'chat.quickAskPlacement': 'where the quick ask box opens',
    'chat.mutedMcpServers':
        'tool servers that never warn you when they are down',
    'chat.updateNotice': 'say in the chat when its ai tool is outdated',
    'chat.opencodeServers': 'your saved local model servers for opencode chats',

    'localModel.enabled': 'run ai on a model server of your own',
    'localModel.url': 'web address of your own model server',
    'localModel.model': 'which model to run, empty for the first one listed',
    'localModel.apiKey': 'password for your model server, if it needs one',

    'mcp.registerWith': "other ai tools that get to use bismuth's tools",

    'codex.writeAgentsMd':
        'let bismuth add memory notes to AGENTS.md for Codex',
    'codex.installRelayHooks': 'let bismuth track Codex sessions in this vault',

    'srs.desiredRetention':
        'how likely you should be to recall a card when it returns',

    'templates.folder': 'folder that holds your templates',
    'templates.newNote': 'template every new note starts from, empty for none',

    'clip.folder': 'folder where saved web pages go',
    'clip.images': 'leave web page pictures online, or download them',

    properties: 'the note properties you use and what type each one is',
    schemas: 'named sets of properties for notes to follow',
    folderSchemas: "which property set each folder's notes follow",
    folderIcons: 'the icon or emoji of each folder',
    fileThemes: 'sheets, drawings and other files with a theme of their own',
    folderVisibility: 'which folders ai may not fully see',
    chatVisibility: 'which past chats ai may not fully see',
    mods: 'which mods are switched on',
    toolbar: 'the buttons at the top of the sidebar',
    tabBar: 'the buttons at the top of the tab list',
    statusBar: 'what the status bar shows, in order',
    homePage: 'what a new tab opens',
    dailyNotes: 'your kinds of daily note, like a journal',
}

/** Setting id -> other words a person may look for it by. */
export const SETTING_ALSO: Record<string, string> = {
    'appearance.theme': 'dark light colour mode',
    'appearance.icon': 'dock',
    'appearance.uiFont': 'typeface interface monospace',
    'appearance.proseFont': 'typeface writing serif',
    'appearance.textSize': 'font bigger smaller zoom scale',
    'appearance.editorFontSize': 'bigger smaller',
    'appearance.uiFontSize': 'bigger smaller',
    'appearance.cursorWidth': 'caret',
    'appearance.cursorGlideMs': 'caret animation smooth',
    'appearance.cursorBlinkSeconds': 'caret flash speed',
    'appearance.transparentMode': 'translucent opacity glass blur background',
    'appearance.transparency': 'transparent mode opacity translucent strength',
    'appearance.transparencyBlur': 'transparent mode frosted glass',
    'appearance.pdfDarkMode': 'invert night',

    'graph.spin': 'rotate animation',
    'graph.spinSpeed': 'rotate rotation',
    'graph.showFps': 'frame rate performance',
    'graph.showGraphLabels': 'titles text',
    'graph.exclude': 'hide ignore',
    'graph.clusterNames': 'communities labels',

    'editor.livePreview': 'markdown render',
    'editor.lineWrapping': 'word',
    'editor.spellcheck': 'typo',
    'editor.aiLines': 'iridescent rainbow author wrote marks agent daemon',
    'editor.lineHeight': 'spacing',
    'editor.autoSaveDelay': 'autosave',
    'editor.mathMacros': 'latex katex newcommand preamble',

    'vault.backupOnSave': 'git history snapshot version undo',

    'attachments.folder': 'uploads images',
    'attachments.onDrop': 'drag reference link',

    'calendar.militaryTime': 'format am pm',
    'calendar.weekStartsOnMonday': 'sunday first day',

    'googleCalendar.syncIntervalMinutes': 'refresh frequency',

    'ui.paneDividerWidth': 'split resize',

    'layout.sidebarSide': 'left right position',
    'layout.tabRailSide': 'left right position tabs',
    'layout.closeTabsAfterDays': 'tidy clean up auto old unused manage',

    'agents.fullAuto': 'permission allow bypass skip dangerously ask confirm yolo autonomous',
    'agents.lockSettings': 'lock protect freeze read-only permission deny block',

    'daemon.enabled': 'memory crons',
    'daemon.inboxRetentionDays': 'delete expire',
    'daemon.notifications': 'notify',
    'daemon.saveSessions': 'history transcripts',
    'daemon.inheritUserMcp': 'servers',
    'daemon.recall.enabled': 'context injection',

    'embeddings.enabled': 'semantic embedding',
    'embeddings.describeImages': 'captions alt pictures',

    'transcription.auto': 'ocr transcribe scan handwriting',
    'transcription.engine': 'ocr marker transcribe',

    'voice.language': 'speech microphone voice',

    'reader.textScale': 'font bigger smaller epub',

    'app.openAtLogin': 'startup launch boot autostart',
    'app.menuBarIcon': 'dock background close quit',

    'jot.note': 'capture inbox quick',
    'jot.dateTime': 'timestamp when',
    'jot.separateNotes': 'individual capture',
    'jot.folder': 'bismuth jots capture',

    'update.autoUpdate': 'upgrade version',

    'chat.provider': 'claude codex agent backend default',
    'chat.quickAskPlacement': 'position',
    'chat.updateNotice': 'upgrade version claude code cli check newest',

    'localModel.enabled': 'ollama lmstudio offline llm',
    'localModel.url': 'ollama lmstudio endpoint',
    'localModel.apiKey': 'token',

    'mcp.registerWith': 'gemini cursor',

    'srs.desiredRetention': 'flashcards spaced repetition review',

    'clip.folder': 'clipper clippings',
    'clip.images': 'clipper',

    properties: 'frontmatter fields',
    fileThemes: 'color colour note look',
    folderVisibility: 'hidden private',
    chatVisibility: 'hidden private',
    mods: 'plugins extensions addons',
    homePage: 'start startup landing',
    dailyNotes: 'diary today',
}
