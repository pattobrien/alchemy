#!/bin/bash
set -euo pipefail
root=$GITHUB_WORKSPACE
out=$RUNNER_TEMP/cache
mkdir -p "$out"
cd "$root"

build() {
  local tag=$1
  shift
  node "$MEASURE" "$tag" "vp run $* build" vp run "$@" --filter "{packages/*}..." build > "$out/$tag.log" 2>&1 || true
  local summary
  summary=$(sed 's/\x1b\[[0-9;]*m//g' "$out/$tag.log" | grep -E 'cache hit' | tail -1 || true)
  echo "$tag: $summary" | tee -a "$GITHUB_STEP_SUMMARY"
  sed 's/\x1b\[[0-9;]*m//g' "$out/$tag.log" | grep -E '^~/' | grep -v 'cache hit' | cut -c1-220 > "$out/$tag.misses" || true
  echo "$tag: $(wc -l < "$out/$tag.misses") steps ran" | tee -a "$GITHUB_STEP_SUMMARY"
  head -5 "$out/$tag.misses"
  grep -E 'error|ERR_|Killed' "$out/$tag.log" | head -5 || true
}

manifest() {
  {
    for d in packages/*/lib submodules/distilled/packages/*/lib; do
      if [ -d "$d" ]; then find "$d" -type f; fi
    done
  } | LC_ALL=C sort | tr '\n' '\0' | xargs -0 sha256sum > "$out/$1.manifest"
  echo "$1: $(wc -l < "$out/$1.manifest") files" | tee -a "$GITHUB_STEP_SUMMARY"
}

compare() {
  local left=$out/$1.manifest right=$2
  if diff "$left" "$right" > "$out/$1.diff"; then
    echo "$1: byte-equal to the clean build" | tee -a "$GITHUB_STEP_SUMMARY"
  else
    echo "$1: $(grep -c '^[<>]' "$out/$1.diff") manifest lines differ, $(grep '^[<>]' "$out/$1.diff" | grep -vc tsbuildinfo) outside tsbuildinfo" | tee -a "$GITHUB_STEP_SUMMARY"
    { grep '^[<>]' "$out/$1.diff" | grep -v tsbuildinfo | head -10; } || true
  fi
}

clean_outputs() {
  rm -rf packages/*/lib submodules/distilled/packages/*/lib
}

reference() {
  clean_outputs
  vp run --no-cache --filter "{packages/*}..." build > "$out/$1.log" 2>&1
  manifest "$1"
}

pointer() {
  if [ "$1" = b ]; then
    git -C submodules/distilled fetch --depth=1 origin "$DISTILLED_B"
    git -C submodules/distilled checkout -q "$DISTILLED_B"
  fi
  git -C submodules/distilled log --oneline -1
}

"$@"
