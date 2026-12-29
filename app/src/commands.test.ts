import { describe, expect, it } from 'bun:test'
import {
    bindCommands,
    resolveButtonCommands,
    type CommandHandlers,
} from './commands'

function noopHandlers(): { handlers: CommandHandlers; calls: string[] } {
    const calls: string[] = []
    const handlers: CommandHandlers = {
        openSettings: () => calls.push('settings'),
        openTerminal: () => calls.push('terminal'),
        newNote: () => calls.push('new-note'),
        newFolder: () => calls.push('new-folder'),
        newBase: () => calls.push('new-base'),
        openCreateMenu: () => calls.push('create-menu'),
        setMode: m => calls.push(`mode:${m}`),
        openDailyNote: id => calls.push(`daily:${id}`),
        openFolder: () => void calls.push('open-folder'),
        newWindow: () => void calls.push('new-window'),
        exportActive: () => calls.push('export'),
        openMods: () => calls.push('mods'),
        openTemplates: () => calls.push('templates'),
        newNoteFromTemplate: () => calls.push('note-template'),
        runModCommand: id => calls.push(`mod:${id}`),
        openSearch: () => {},
        newSpreadsheet: () => {},
        newDrawing: () => {},
        importAnki: () => {},
        openGraph: () => {},
        toggleGraphLocal: () => {},
        openInbox: () => {},
        openCrons: () => {},
        openServices: () => {},
        openDaemonLog: () => {},
        editDaemonIdentity: () => {},
        openFeedback: () => {},
        equalizePanes: () => {},
        splitPaneRight: () => {},
        splitPaneDown: () => {},
        closeFocusedPane: () => {},
        focusPaneLeft: () => {},
        focusPaneRight: () => {},
        focusPaneUp: () => {},
        focusPaneDown: () => {},
        toggleSidebar: () => {},
        toggleTabRail: () => {},
        moveSidebarSide: () => {},
        moveTabRailSide: () => {},
        toggleStatusBar: () => {},
        toggleTransparentMode: () => {},
        togglePdfDarkMode: () => {},
        setHomePage: () => {},
        resetHomePage: () => {},
        resetSetting: () => {},
        pickFileTheme: () => {},
        newTab: () => {},
        closeActiveTab: () => {},
        reopenClosedTab: () => {},
        historyBack: () => {},
        historyForward: () => {},
        detectAiActive: () => {},
        openDaemonOwner: () => {},
        openDaemonSetup: () => {},
        updateDaemon: () => {},
        openBismuthInstall: () => {},
        openFreeAgentSetup: () => {},
        updateApp: () => {},
        cancelAppUpdate: () => {},
        switchToRelease: () => {},
        openEditDictionary: () => {},
        openSaveWebPage: () => {},
        archiveTasks: () => {},
        archiveAllTasks: () => {},
        gcalConnect: () => {},
        gcalSync: () => {},
        gcalDisconnect: () => {},
        openEmojiLibrary: () => {},
        newChat: () => {},
        quickAsk: () => {},
        zoomIn: () => {},
        zoomOut: () => {},
        zoomReset: () => {},
    }
    return { handlers, calls }
}

describe('bindCommands', () => {
    it('binds every catalog id to a runnable action', () => {
        const { handlers } = noopHandlers()
        const map = bindCommands(handlers)
        expect(map.get('terminal')?.label).toBe('Open Terminal')
        expect(map.get('graph-both')?.icon).toBe('Network')
        expect(map.get('nope')).toBeUndefined()
    })

    it('runs the matching handler for each command', () => {
        const { handlers, calls } = noopHandlers()
        const map = bindCommands(handlers)
        map.get('new-note')!.action()
        map.get('graph-2nd')!.action()
        map.get('settings')!.action()
        expect(calls).toEqual(['new-note', 'mode:2nd', 'settings'])
    })

    it('binds graph-local to the local lens toggle, never to a graph mode', () => {
        const { handlers, calls } = noopHandlers()
        let on = false
        Object.assign(handlers, {
            toggleGraphLocal: () => {
                on = !on
                calls.push('local')
            },
            graphLocalOn: () => on,
        })
        const local = bindCommands(handlers).get('graph-local')!
        expect(local.isOn?.()).toBe(false)
        local.action()
        expect(calls).toEqual(['local'])
        expect(local.isOn?.()).toBe(true)
    })

    it('binds the three shell-layout commands to their handlers', () => {
        const { handlers, calls } = noopHandlers()
        Object.assign(handlers, {
            moveSidebarSide: () => calls.push('move-sidebar'),
            moveTabRailSide: () => calls.push('move-rail'),
            toggleStatusBar: () => calls.push('status-bar'),
        })
        const map = bindCommands(handlers)
        expect(map.get('move-sidebar-side')?.label).toBe('Move sidebar to other side')
        expect(map.get('move-tab-rail-side')?.icon).toBe('Columns2')
        expect(map.get('toggle-status-bar')?.icon).toBe('PanelBottom')
        map.get('move-sidebar-side')!.action()
        map.get('move-tab-rail-side')!.action()
        map.get('toggle-status-bar')!.action()
        expect(calls).toEqual(['move-sidebar', 'move-rail', 'status-bar'])
    })

    it("binds the create commands (new-base + create-menu '+')", () => {
        const { handlers, calls } = noopHandlers()
        const map = bindCommands(handlers)
        expect(map.get('new-base')?.label).toBe('New base')
        expect(map.get('new-base')?.icon).toBe('Database')
        expect(map.get('create-menu')?.icon).toBe('Plus')
        map.get('new-base')!.action()
        map.get('create-menu')!.action()
        expect(calls).toEqual(['new-base', 'create-menu'])
    })

    it('binds the file-menu commands (open-folder / new-window / export)', () => {
        const { handlers, calls } = noopHandlers()
        const map = bindCommands(handlers)
        expect(map.get('open-folder')?.label).toBe('Open folder…')
        expect(map.get('new-window')?.icon).toBe('AppWindow')
        map.get('open-folder')!.action()
        map.get('new-window')!.action()
        map.get('export')!.action()
        expect(calls).toEqual(['open-folder', 'new-window', 'export'])
    })

    it('opens each daemon page with its own command', () => {
        const { handlers } = noopHandlers()
        const opened: string[] = []
        const map = bindCommands({
            ...handlers,
            openInbox: () => opened.push('inbox'),
            openCrons: () => opened.push('crons'),
            openServices: () => opened.push('services'),
            openDaemonLog: () => opened.push('log'),
            editDaemonIdentity: () => opened.push('identity'),
        })
        for (const id of ['open-inbox', 'open-crons', 'open-services', 'open-daemon-log', 'edit-daemon-identity'])
            map.get(id)!.action()
        expect(opened).toEqual(['inbox', 'crons', 'services', 'log', 'identity'])
    })

    it('binds open-mods and runs a mod command with its full id', () => {
        const { handlers, calls } = noopHandlers()
        const map = bindCommands(handlers, [], [
            {
                id: 'mod:quick-capture:add',
                modId: 'quick-capture',
                modName: 'Quick capture',
                label: 'Quick capture: Add',
                icon: 'Wrench',
            },
        ])
        expect(map.get('open-mods')?.label).toBe('Open mods')
        map.get('open-mods')!.action()
        const mc = map.get('mod:quick-capture:add')
        expect(mc?.label).toBe('Quick capture: Add')
        mc!.action()
        expect(calls).toEqual(['mods', 'mod:mod:quick-capture:add'])
        expect(bindCommands(handlers).get('mod:quick-capture:add')).toBeUndefined()
    })

    it('registers a daily-note:<id> command per config', () => {
        const { handlers, calls } = noopHandlers()
        const map = bindCommands(handlers, [
            {
                id: 'journal',
                label: 'Journal',
                icon: 'BookOpen',
                folder: 'Journal',
                fileName: '{{date}} journal',
                template: '',
            },
        ])
        const cmd = map.get('daily-note:journal')
        expect(cmd?.label).toBe('Create Daily Note: Journal')
        expect(cmd?.icon).toBe('BookOpen')
        cmd!.action()
        expect(calls).toEqual(['daily:journal'])
    })
})

describe('resolveButtonCommands', () => {
    const { handlers } = noopHandlers()
    const map = bindCommands(handlers)

    it('resolves a single `command` to one bound command', () => {
        const out = resolveButtonCommands({ command: 'new-note' }, map)
        expect(out.map(c => c.id)).toEqual(['new-note'])
    })

    it('resolves a `commands` list in order', () => {
        const out = resolveButtonCommands(
            { commands: ['new-note', 'terminal'] },
            map,
        )
        expect(out.map(c => c.id)).toEqual(['new-note', 'terminal'])
    })

    it('lets `commands` win when both keys are present', () => {
        const out = resolveButtonCommands(
            { command: 'settings', commands: ['new-note', 'terminal'] },
            map,
        )
        expect(out.map(c => c.id)).toEqual(['new-note', 'terminal'])
    })

    it('silently skips unknown ids, keeping the resolvable subset in order', () => {
        const out = resolveButtonCommands(
            { commands: ['new-note', 'nope', 'terminal'] },
            map,
        )
        expect(out.map(c => c.id)).toEqual(['new-note', 'terminal'])
    })

    it('returns [] for an unknown single command', () => {
        expect(resolveButtonCommands({ command: 'nope' }, map)).toEqual([])
    })

    it('returns [] for an empty commands list', () => {
        expect(resolveButtonCommands({ commands: [] }, map)).toEqual([])
    })

    it('falls back to `command` when `commands` is present but empty', () => {
        // Precedence is "non-empty commands wins, else command" — an empty list is not a win.
        const out = resolveButtonCommands(
            { command: 'new-note', commands: [] },
            map,
        )
        expect(out.map(c => c.id)).toEqual(['new-note'])
    })

    it('returns [] when neither key is present', () => {
        expect(resolveButtonCommands({}, map)).toEqual([])
    })
})
