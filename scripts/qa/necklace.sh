#!/usr/bin/env bash
# Necklace acceptance in the editor, on a temporary copy of the Petite model. Needs Edge, ports 15894/26867.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${HUMANOIT_HOME:?Set HUMANOIT_HOME to your Humanoit data folder.}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home"
cp -R "$HUMANOIT_HOME/PrivateAssets" "$work/home/"
export HUMANOIT_HOME="$work/home" HUMANOIT_PROJECTS="$work/projects"
qa=scripts/qa/necklace.mts
names='intact neighbor shifted corrected missing oversize'
for name in $names; do
  node $qa fixture "$name" > "$work/$name.glb"
  part=$(node scripts/inspect-glb.mjs '{"id":"node:0/primitive:0"}' < "$work/$name.glb" |
    grep -oE 'p[0-9a-f]{16}-[0-9]+' | head -1)
  node scripts/fit/rigid-parts.mts "$work/$name.glb" node:0/primitive:0 "$part" neck_01 "Necklace $name" \
    "$work/$name.garment.json"
done
for name in $names; do cat "$work/$name.garment.json"; echo; done | node $qa run "$work/home"
test -f "$work/projects/Necklace QA.humanoit"
