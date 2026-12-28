// Subprocess probe for brokenVault.test.ts: config.ts reads BISMUTH_DAEMON_DIR once at import, so
// the boot and reconcile passes run here with their own env. Prints what they logged, as JSON.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bootVaults, reconcileVaults } from '../src/daemon/index.ts'

const base = process.argv[2]!
const [broken, good, gone] = ['broken', 'good', 'gone'].map(name => {
    const root = join(base, name)
    mkdirSync(root)
    writeFileSync(join(root, '.settings'), 'daemon:\n    enabled: true\n')
    return root
}) as [string, string, string]
// A file where the daemon's folder belongs: creating the vault's folders throws.
writeFileSync(join(broken, '.daemon'), '')
const register = (...roots: string[]) =>
    writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify(roots))

const lines: string[] = []
const print = console.log
console.log = (...args: unknown[]) => void lines.push(args.join(' '))
const taken = () => lines.splice(0)

register(broken, good, gone)
let loopsStarted = false
await bootVaults(() => (loopsStarted = true))
const boot = taken()

register(broken, good)
await reconcileVaults()
await reconcileVaults()
const reconcile = taken()

rmSync(join(broken, '.daemon'))
await reconcileVaults()
const repaired = taken()

print(JSON.stringify({ broken, good, gone, loopsStarted, boot, reconcile, repaired, made: existsSync(join(broken, '.daemon', 'crons')) }))
process.exit(0)
