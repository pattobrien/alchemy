failed=0
snapshot="$RUNNER_TEMP/task-cache-base"
cache=node_modules/.vite/task-cache

step() {
  local scenario=$1 name=$2
  shift 2
  local out="$RUNNER_TEMP/out-$scenario-$name.txt"
  node "$MEASURE" "$scenario/$name" "$scenario $name" "$@" > "$out" 2>&1 || failed=1
  echo "== $scenario/$name $(tail -1 "$RUNNER_TEMP/measurements.jsonl")"
  if [ "$MEASURE_SIDE" = vp ] && [[ " $* " == *" vp run "* ]]; then
    vp run --last-details 2>&1 | sed 's/\x1b\[[0-9;]*m//g' > "$RUNNER_TEMP/details-$scenario-$name.txt" || true
    grep -E '^Statistics' "$RUNNER_TEMP/details-$scenario-$name.txt" || true
  fi
}

pipeline_vp() {
  local s=$1
  step "$s" build vp run --filter "{packages/*}..." build
  step "$s" exports git diff --exit-code -- 'packages/*/package.json'
  step "$s" typecheck vp run typecheck
  step "$s" lint env RAYON_NUM_THREADS=3 vp run lint
  step "$s" validate vp run @alchemy.run/scripts#validate:publish-packages
  step "$s" test-node-utils vp run @alchemy.run/node-utils#test
  step "$s" test-pkg vp run @alchemy.run/pkg#test
  step "$s" test-core vp run alchemy#test test/plan.test.ts test/apply.test.ts --retry 0 --concurrency unbounded
  step "$s" test-cli vp run alchemy#test test/Cli/launcher.test.ts test/Cli/exitCodes.test.ts --retry 0 --concurrency 1
  step "$s" test-domain vp run @alchemy.run/integration-tests#test test/Domain --retry 0
  step "$s" test-cli-env vp run @alchemy.run/integration-tests#test test/Cli/ProviderCheckEnv.test.ts --retry 0 --concurrency 1
}

pipeline_main() {
  local s=$1
  step "$s" build pnpm -r --filter "{./packages/*}..." run build:package
  step "$s" exports pnpm exports:check
  step "$s" typecheck pnpm typecheck
  step "$s" fmt pnpm format:check
  step "$s" lint-providers pnpm lint:providers
  step "$s" lint pnpm exec oxlint -c oxlint.config.ts
  step "$s" lint-tests pnpm lint:tests
  step "$s" validate pnpm validate:publish-packages
  step "$s" test-node-utils pnpm -C packages/node-utils test
  step "$s" test-pkg pnpm -C packages/pkg test
  step "$s" test-core pnpm test test/plan.test.ts test/apply.test.ts --retry 0 --concurrency unbounded
  step "$s" test-cli pnpm test test/Cli/launcher.test.ts test/Cli/exitCodes.test.ts --retry 0 --concurrency 1
  step "$s" test-domain pnpm test:integration test/Domain --retry 0
  step "$s" test-cli-env pnpm test:integration test/Cli/ProviderCheckEnv.test.ts --retry 0 --concurrency 1
}

edit() {
  case $1 in
    D) printf '\nexport const warmCacheProbe = "probe";\n' >> packages/neon/src/Migrations.ts ;;
    E) sed -i 's|(entry): entry is \[string, string\] => entry\[1\] !== undefined,|(entry): entry is [string, string] => typeof entry[1] === "string",|' packages/alchemy/src/Tags.ts ;;
    F) printf '\nexport const warmCacheProbe = "probe";\n' >> packages/alchemy/src/Resource.ts ;;
  esac
  git diff --stat
  if git diff --quiet -- packages/neon/src packages/alchemy/src; then
    echo "edit $1 changed nothing"
    exit 1
  fi
}

revert() {
  git checkout -- packages/neon/src/Migrations.ts packages/alchemy/src/Tags.ts packages/alchemy/src/Resource.ts
}

remove_outputs() {
  local repo
  for repo in . submodules/distilled; do
    git -C "$repo" ls-files -z --others --ignored --exclude-standard --directory \
      | grep -zv -e 'node_modules/' -e '^examples/prisma-tanstack-start/src/prisma/' \
      | (cd "$repo" && xargs -0 rm -rf)
  done
}

restore_cache() {
  rm -rf "$cache"
  cp -a "$snapshot" "$cache"
}

fresh() {
  remove_outputs
  restore_cache
  echo "fresh: $(find packages submodules/distilled/packages -maxdepth 2 -name lib -not -path '*/node_modules/*' | wc -l) lib directories left"
}

cache_size() {
  {
    echo "task cache after $1: $(du -sb "$cache" | cut -f1) bytes on disk, $(find "$cache" -type f | wc -l) files"
    echo "task cache after $1, tar | gzip: $(tar -C "$cache" -cf - . | gzip -c | wc -c) bytes"
  } | tee -a "$GITHUB_STEP_SUMMARY"
}
