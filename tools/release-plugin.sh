#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Ryan Ye
#
# Release one plugin: sign, pack and verify it, publish the zip as a GitHub release of the plugin's own repository,
# and add it to the signed catalogue in a worship-rig checkout. The catalogue commit and push are left to you.
# A release that needs a later Rig than the one listed is added beside it (the entry's `newer`, spec section 19), so
# people on the earlier Rig keep the release they can run. The run prints which release each Rig gets.
#
#   tools/release-plugin.sh [--dry-run] [--repo owner/name] [--key-id rig-2026-a] [--keep]
#                           <plugin-dir> <private.pem> <worship-rig checkout>
#
#   <plugin-dir>   the folder holding manifest.json, inside a git repository. What is released is that folder as
#                  committed at HEAD (git archive), so commit and push first.
#   <private.pem>  the signing key. Only rigp reads it.
#   --repo         the GitHub repository for the release (default: the origin remote, else ryanmye/<repo folder>)
#   --dry-run      do everything locally (sign, pack, verify, a catalogue update on a copy), print what a real run
#                  would do, and change nothing: no gh, no git, nothing written to the checkout
#   --trust id=key a test key, with --dry-run only (Rig trusts only its pinned keys)
#   --keep         keep the staging folder
#   --yes          skip the y/N question (for running without a terminal; the plan is still printed)
#
# A real run prints the plan and asks y/N before the first gh or git write.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RIGP="$HERE/rigp.mjs"
DRY=0
YES=0
KEEP=0
REPO=""
KEY_ID="rig-2026-a"
TRUST=()
POS=()

die() { echo "release-plugin: $*" >&2; exit 1; }
usage() { sed -n '10,23p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --keep) KEEP=1 ;;
    --yes) YES=1 ;;
    --repo) [ $# -ge 2 ] || usage; REPO="$2"; shift ;;
    --key-id) [ $# -ge 2 ] || usage; KEY_ID="$2"; shift ;;
    --trust) [ $# -ge 2 ] || usage; TRUST+=(--trust "$2"); shift ;;
    -h|--help) usage ;;
    -*) echo "unknown option $1" >&2; usage ;;
    *) POS+=("$1") ;;
  esac
  shift
done
[ ${#POS[@]} -eq 3 ] || usage
PLUGIN_DIR="$(cd "${POS[0]}" 2>/dev/null && pwd)" || die "${POS[0]}: not a folder"
KEY="${POS[1]}"
CHECKOUT="$(cd "${POS[2]}" 2>/dev/null && pwd)" || die "${POS[2]}: not a folder"
[ -f "$KEY" ] || die "$KEY: no such key file"
[ -f "$PLUGIN_DIR/manifest.json" ] || die "$PLUGIN_DIR has no manifest.json"
[ -d "$CHECKOUT/docs/site" ] || die "$CHECKOUT does not look like a worship-rig checkout (no docs/site)"
if [ ${#TRUST[@]} -gt 0 ] && [ $DRY -eq 0 ]; then die "--trust is for --dry-run only"; fi
command -v node >/dev/null || die "needs node 22"
command -v git >/dev/null || die "needs git"
if [ $DRY -eq 0 ]; then
  command -v gh >/dev/null || die "needs gh (GitHub CLI), signed in"
  command -v curl >/dev/null || die "needs curl"
fi

TOP="$(git -C "$PLUGIN_DIR" rev-parse --show-toplevel 2>/dev/null)" || die "$PLUGIN_DIR is not in a git repository"
PREFIX="$(git -C "$PLUGIN_DIR" rev-parse --show-prefix)"
SHA="$(git -C "$TOP" rev-parse HEAD)"
field() { node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(m[process.argv[2]] ?? "")' "$PLUGIN_DIR/manifest.json" "$1"; }
ID="$(field id)"
VERSION="$(field version)"
NAME="$(field name)"
[ -n "$ID" ] && [ -n "$VERSION" ] || die "manifest.json needs id and version"
TAG="v$VERSION"
ZIPNAME="$ID-$VERSION.zip"

if [ -z "$REPO" ]; then
  ORIGIN="$(git -C "$TOP" remote get-url origin 2>/dev/null || true)"
  REPO="$(printf '%s' "$ORIGIN" | sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' | sed 's/\.git$//')"
  [ -n "$REPO" ] || REPO="ryanmye/$(basename "$TOP")"
fi
printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' || die "--repo must be owner/name"
URL="https://github.com/$REPO/releases/download/$TAG/$ZIPNAME"
INDEX_REL="docs/site/plugins/index.json"
INDEX="$CHECKOUT/$INDEX_REL"

problems=()
if [ -n "$(git -C "$TOP" status --porcelain -- "$PLUGIN_DIR")" ]; then
  problems+=("$PLUGIN_DIR has uncommitted changes (the release is HEAD, $SHA)")
fi
if [ -z "$(git -C "$TOP" branch -r --contains "$SHA" 2>/dev/null)" ]; then
  problems+=("HEAD $SHA is not on any remote branch here: push the plugin repository first")
fi
if git -C "$CHECKOUT" rev-parse --git-dir >/dev/null 2>&1 && \
  [ -n "$(git -C "$CHECKOUT" status --porcelain -- "$INDEX_REL" 2>/dev/null)" ]; then
  problems+=("$INDEX_REL has uncommitted changes in the checkout")
fi
if [ ${#problems[@]} -gt 0 ]; then
  for p in "${problems[@]}"; do echo "warning: $p" >&2; done
  [ $DRY -eq 1 ] || die "fix the above first"
fi

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/rig-release.XXXXXX")"
cleanup() { if [ $KEEP -eq 0 ]; then rm -rf "$STAGE"; else echo "staging kept: $STAGE"; fi; }
trap cleanup EXIT
mkdir "$STAGE/plugin"
git -C "$TOP" archive --format=tar "$SHA:$PREFIX" | tar -x -C "$STAGE/plugin"

echo "== $NAME $VERSION ($ID), from $REPO at ${SHA:0:12}"
echo "-- sign"
node "$RIGP" sign "$STAGE/plugin" --key "$KEY" --key-id "$KEY_ID" ${TRUST[@]+"${TRUST[@]}"}
echo "-- verify"
node "$RIGP" verify "$STAGE/plugin" ${TRUST[@]+"${TRUST[@]}"}
echo "-- pack"
node "$RIGP" pack "$STAGE/plugin" -o "$STAGE/$ZIPNAME" ${TRUST[@]+"${TRUST[@]}"}
node "$RIGP" verify "$STAGE/$ZIPNAME" ${TRUST[@]+"${TRUST[@]}"}
ZIP_SHA="$(shasum -a 256 "$STAGE/$ZIPNAME" | cut -d' ' -f1)"
ZIP_SIZE="$(wc -c < "$STAGE/$ZIPNAME" | tr -d ' ')"
echo "-- catalogue (on a copy)"
INDEX_BEFORE=""
if [ -f "$INDEX" ]; then
  cp "$INDEX" "$STAGE/index.json"
  INDEX_BEFORE="$(shasum -a 256 "$INDEX" | cut -d' ' -f1)"
fi
node "$RIGP" catalogue add --index "$STAGE/index.json" --key "$KEY" --key-id "$KEY_ID" --zip "$STAGE/$ZIPNAME" \
  --url "$URL" ${TRUST[@]+"${TRUST[@]}"}
node "$RIGP" catalogue verify "$STAGE/index.json" ${TRUST[@]+"${TRUST[@]}"}

NOTES="$NAME $VERSION for Worship Rig. Install it from Settings › Plugins › Available in Rig $(field minRig) or later.

$ZIPNAME: sha256 $ZIP_SHA, $ZIP_SIZE bytes, signed with $KEY_ID."

cat <<EOF

Plan:
  1. gh release create $TAG --repo $REPO --target $SHA --title "$NAME $VERSION" <notes> $ZIPNAME
     (creates the tag $TAG on GitHub and uploads the zip: sha256 $ZIP_SHA, $ZIP_SIZE bytes)
  2. download $URL and check its sha256
  3. write the signed catalogue to $INDEX
Then you commit and push the catalogue:
  git -C "$CHECKOUT" add $INDEX_REL
  git -C "$CHECKOUT" commit -m "Plugins: $ID $VERSION"
  git -C "$CHECKOUT" push
EOF

if [ $DRY -eq 1 ]; then
  echo
  echo "dry run: nothing published, nothing written to $CHECKOUT"
  exit 0
fi

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then die "$REPO already has a release $TAG"; fi
if [ $YES -eq 1 ]; then answer=y; echo; echo "--yes: running steps 1-3"; else
  printf '\nRun steps 1-3? [y/N] '
  read -r answer < /dev/tty || answer=""
fi
case "$answer" in y|Y|yes|YES) ;; *) echo "stopped; nothing published"; exit 1 ;; esac

gh release create "$TAG" --repo "$REPO" --target "$SHA" --title "$NAME $VERSION" --notes "$NOTES" \
  "$STAGE/$ZIPNAME"

ok=0
for attempt in 1 2 3 4 5; do
  if curl -fsSL "$URL" -o "$STAGE/download.zip"; then
    if [ "$(shasum -a 256 "$STAGE/download.zip" | cut -d' ' -f1)" = "$ZIP_SHA" ]; then ok=1; break; fi
    echo "the download does not match yet (attempt $attempt)" >&2
  fi
  sleep 3
done
[ $ok -eq 1 ] || die "the release asset at $URL does not match the zip; the catalogue was not written. Check the release on GitHub."

if [ -f "$INDEX" ]; then
  [ "$(shasum -a 256 "$INDEX" | cut -d' ' -f1)" = "$INDEX_BEFORE" ] || die "$INDEX changed during the release; run again"
elif [ -n "$INDEX_BEFORE" ]; then
  die "$INDEX disappeared during the release"
fi
mkdir -p "$(dirname "$INDEX")"
cp "$STAGE/index.json" "$INDEX"
node "$RIGP" catalogue verify "$INDEX"
echo
echo "Released $ID $VERSION. The catalogue is written but not committed: commit and push it (above)."
