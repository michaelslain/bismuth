#!/bin/sh
# linuxdeploy runs patchelf on every executable in usr/bin; that corrupts a Bun-compiled one
# (its payload trails the ELF), so the gtk plugin's ldd pass then fails. This stands in for
# patchelf (linuxdeploy reads the PATCHELF env var) and leaves a Bun-compiled file alone.
# repairAppImage.ts stays as the check behind it.
for last; do :; done
if [ -f "$last" ] && LC_ALL=C grep -qaF -e '---- Bun! ----' "$last"; then
    exit 0
fi
exec patchelf "$@"
