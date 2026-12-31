// Runtime re-export of core's check of which chats hold hidden text. A plain .js file with a hand-written .d.ts, for the
// reason coreBrain.js gives.
export { chatLogs, chatsHoldingHidden, foldText, hiddenSet } from '../../../core/src/hiddenInChats.ts'
export { otherVaults } from '../../../core/src/strayLink.ts'
export { STOP_NOTICE } from '../../../core/src/chatSoftStop.ts'
export { readRegisteredVaultRoots } from '../../../core/src/vaultRegistry.ts'
