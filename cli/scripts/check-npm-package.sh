#!/usr/bin/env bash
# Installs a built @diffplug/selfie package where nothing else is, and renders a story of this repository's
# built Storybook with it: `docs/specs/cli.md` -> Package.
#
#   cli/scripts/check-npm-package.sh <package-dir>
set -euo pipefail
package="$(cd "$1" && pwd)"
root="$(cd "$(dirname "$0")/../.." && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

(cd "$package" && npm pack --silent --pack-destination "$scratch" > /dev/null)
cd "$scratch" && npm init -y > /dev/null
npm install --silent --no-audit --no-fund "$scratch"/diffplug-selfie-*.tgz
./node_modules/.bin/selfie skill quickstart > /dev/null

cd "$root"
story="$(node -e 'const { entries } = require("./ui/storybook-static/index.json"); console.log(Object.values(entries).find((e) => e.type === "story").id)')"
"$scratch/node_modules/.bin/selfie" flakes --times 2 --story "$story" > /dev/null
echo "The packed package installed, and rendered $story."
