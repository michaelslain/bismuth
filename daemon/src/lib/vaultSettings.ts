// The settings reader lives in @bismuth/memory so the relay hooks can use it without reaching
// into the daemon workspace; daemon importers keep this path.
export {
    SETTINGS_SHAPES,
    VaultSettingsParseError,
    readVaultSettingsDoc,
} from '@bismuth/memory'
