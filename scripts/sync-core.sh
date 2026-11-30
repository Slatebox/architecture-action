#!/usr/bin/env bash
# Copy the architecture core (MIT) from a Slatebox checkout into src/core, and record which
# commit it came from. Usage: scripts/sync-core.sh <path to a Slatebox app checkout>
set -euo pipefail
app="${1:?usage: scripts/sync-core.sh <slatebox checkout>}"
here="$(cd "$(dirname "$0")/.." && pwd)"
src="$app/web/app/imports/api/common"
test -f "$src/architecture/impact.mjs" || { echo "no architecture core under $src" >&2; exit 1; }
rm -rf "$here/src/core/architecture" "$here/src/core/mermaid"
mkdir -p "$here/src/core/mermaid"
cp -R "$src/architecture" "$here/src/core/architecture"
rm -rf "$here/src/core/architecture/fixtures"
cp "$src/mermaid/text.mjs" "$here/src/core/mermaid/text.mjs"
cp "$src/architecture/fixtures/acme-monorepo.mjs" "$here/test/fixtures/acme-monorepo.mjs"
sha="$(git -C "$app" rev-parse HEAD)"
printf 'Copied from https://github.com/Slatebox/slatebox at %s\n(web/app/imports/api/common/architecture and mermaid/text.mjs), MIT.\nRefresh with scripts/sync-core.sh <checkout>, then npm run build.\n' "$sha" > "$here/src/core/SOURCE"
echo "core synced from $sha"
