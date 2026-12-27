// bench/readme/stage.ts — the real app on a fresh copy of the made-up vault, with a browser on it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mintToken, spawnGroup, startVite, stopGroup, waitFor } from '../appHarness'
import { launchChrome, type Cdp } from '../chromeSession'
import { createHand, pageScript } from './film'
import { PAPER_FILE, PAPER_HTML } from './paper'
import { readmeVault } from './vault'

const REPO = join(import.meta.dir, '../..')

const freePort = () =>
    new Promise<number>((res, rej) => {
        const s = createServer()
        s.once('error', rej)
        s.listen(0, '127.0.0.1', () => {
            const { port } = s.address() as { port: number }
            s.close(() => res(port))
        })
    })

/** Nothing here may reach the person's own app: no inherited address, no `~/.bismuth`. */
const cleanEnv = (home: string) => {
    const env: Record<string, string | undefined> = { ...process.env, BROWSER: 'none', BISMUTH_HOME: home, BISMUTH_RUN_DIR: join(home, 'run'), BISMUTH_GCAL_DIR: join(home, 'gcal') }
    for (const k of Object.keys(env))
        if ((k.startsWith('BISMUTH_') && !['BISMUTH_HOME', 'BISMUTH_RUN_DIR', 'BISMUTH_GCAL_DIR'].includes(k)) || k === 'CLAUDE_RELAY_URL' || k === 'CLAUDE_ENV_FILE') delete env[k]
    return env
}

export type Stage = Awaited<ReturnType<typeof setStage>>

export async function setStage(today: string) {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-readme-'))
    const vault = join(root, 'night sky')
    const home = join(root, 'home')
    const memory = join(vault, '.daemon', 'memory')
    process.on('exit', () => rmSync(root, { recursive: true, force: true }))
    const seed: Record<string, string | Uint8Array> = readmeVault(today)
    const write = (rel: string, data: string | Uint8Array) => {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), data)
    }
    for (const [rel, text] of Object.entries(seed)) write(rel, text)
    for (const d of [memory, join(home, 'run'), join(home, 'gcal')]) mkdirSync(d, { recursive: true })

    const chrome = await launchChrome({ label: 'readme', width: 1440, height: 900 })
    const printer = await chrome.newPage()
    await printer('Page.setDocumentContent', { frameId: (await printer('Page.getFrameTree')).frameTree.frame.id, html: PAPER_HTML })
    const { data } = await printer('Page.printToPDF', { preferCSSPageSize: true })
    seed[PAPER_FILE] = Buffer.from(data, 'base64')
    write(PAPER_FILE, seed[PAPER_FILE])
    await chrome.closePage(printer)

    const token = mintToken()
    const [corePort, appPort] = [await freePort(), await freePort()]
    const core = `http://localhost:${corePort}`
    const app = `http://localhost:${appPort}`
    const env = cleanEnv(home)
    // Its own dependency cache: one shared with the person's `dev:browser` re-optimizes under their open tab.
    const viteConfig = join(root, 'vite.config.ts')
    writeFileSync(viteConfig, `import config from ${JSON.stringify(join(REPO, 'app/vite.config.ts'))}\nexport default async (env: any) => ({ ...(await (typeof config === 'function' ? config(env) : config)), cacheDir: ${JSON.stringify(join(root, 'vite-cache'))} })\n`)
    const servers = [
        spawnGroup('bun', ['--preload', join(import.meta.dir, 'fixedDay.ts'), join(REPO, 'core/src/server.ts'), '--port', String(corePort), '--vault', vault, '--memory', memory], { ...env, README_DAY: today, BISMUTH_OWNER_TOKEN: token, BISMUTH_VAULT: vault, BISMUTH_MEMORY: memory }),
        startVite(appPort, { ...env, VITE_OWNER_TOKEN: token, VITE_API_BASE: core }, ['--host', 'localhost', '--config', viteConfig]),
    ]
    const headers = { 'X-Bismuth-Token': token, 'content-type': 'application/json' }
    if (!(await waitFor(async () => (await fetch(`${core}/tree`, { headers })).ok, 90_000))) throw new Error('core did not start')
    if (!(await waitFor(async () => (await fetch(app)).ok, 90_000))) throw new Error('the app did not start')

    /** Steer the open window the way `bismuth app` does. */
    const ui = async (action: string, args: object = {}) => {
        const r = (await (await fetch(`${core}/ui/command`, { method: 'POST', headers, body: JSON.stringify({ action, args }) })).json()) as any
        if (!r.ok) throw new Error(`${action} ${JSON.stringify(args)}: ${r.error}`)
        return r.result
    }

    /** Undo what the last scene wrote: a highlight in the PDF, a moved card, a file beside another. */
    const restore = () => {
        for (const rel of new Bun.Glob('**/*').scanSync({ cwd: vault })) if (!(rel in seed)) rmSync(join(vault, rel))
        for (const [rel, data] of Object.entries(seed)) if (!existsSync(join(vault, rel)) || !readFileSync(join(vault, rel)).equals(Buffer.from(data))) write(rel, data)
    }

    /** A new window on the app at this size, with nothing remembered from the last one. */
    const open = async (o: { width: number; height: number; scale: number; settings?: (yaml: string) => string }) => {
        const page: Cdp = chrome.page
        // away from the last scene first: the editor saves what is pending as its page closes
        await page('Page.navigate', { url: 'about:blank' })
        await Bun.sleep(300)
        restore()
        write('.settings', (o.settings ?? (s => s))(seed['.settings'] as string))
        await page('Storage.clearDataForOrigin', { origin: app, storageTypes: 'all' })
        await page('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: o.scale, mobile: false })
        await page('Page.navigate', { url: app })
        const hand = createHand(page, { x: o.width / 2, y: o.height - 40 }, o)
        const up = await waitFor(async () => (await fetch(`${core}/ui/windows`, { headers }).then(r => r.json()) as unknown[]).length === 1 && (await hand.ev<number>('document.querySelectorAll("canvas").length')) > 0, 120_000)
        if (!up) throw new Error('the app window did not come up')
        await Bun.sleep(1500)
        return { page, hand }
    }
    await chrome.page('Page.addScriptToEvaluateOnNewDocument', { source: pageScript(today) })
    const close = async () => {
        chrome.close()
        await Promise.all(servers.map(stopGroup))
    }
    return { ui, open, close }
}
