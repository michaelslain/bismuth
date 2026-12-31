// core/src/keysDir.ts
// The folder of the keys that the settings name as set (settingsKeys.ts), apart from what reads them: the daemon closes it
// to agents without taking in the settings' schema.
import { bismuthHome } from './bismuthHome'

export const keysDir = (): string => bismuthHome('keys')
