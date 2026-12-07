#!/bin/bash
set -u
probes=(
  packages/alchemy-test/src/TypecheckProbe.ts
  packages/domain/test/TypecheckProbe.ts
  packages/alchemy/test/TypecheckProbe.ts
  packages/integration-tests/test/TypecheckProbe.test.ts
  packages/cloudflare/test/types/TypecheckProbe.ts
  examples/aws-router/src/TypecheckProbe.ts
)
for probe in "${probes[@]}"; do
  printf 'export const probe: number = "not a number";\n' > "$probe"
done
printf '\nexport const probe: number = "not a number";\n' >> packages/integration-tests/test/Cloudflare/Workers/fixtures/ambient-types/ambient-durable-object-state.ts
printf '\nexport const probe: number = "not a number";\n' >> packages/integration-tests/test/Cloudflare/Workers/fixtures/ambient-types/declarations/ambient.ts
probes+=(
  packages/integration-tests/test/Cloudflare/Workers/fixtures/ambient-types/ambient-durable-object-state.ts
  packages/integration-tests/test/Cloudflare/Workers/fixtures/ambient-types/declarations/ambient.ts
)
echo "before (main's ask): vp lint --type-check-only packages/alchemy-test/src packages/domain/test"
vp lint --type-check-only packages/alchemy-test/src packages/domain/test 2>&1 | tail -2
vp run --no-cache --filter "{packages/*}" --filter "{examples/**}" --filter "{benchmark/*}" --filter "{scripts}" --filter "{stacks}" typecheck > "$RUNNER_TEMP/probes.txt" 2>&1
echo "vp run typecheck over every package: exit=$?"
missed=0
for probe in "${probes[@]}"; do
  if grep -q "$(basename "$probe").*TS2322" "$RUNNER_TEMP/probes.txt"; then
    echo "type-checked: $probe"
  else
    echo "NOT type-checked: $probe"
    missed=1
  fi
done
for project in demos/cli demos/domain-verify demos/effect-prezzy; do
  node_modules/.bin/tsrs --noEmit -p "$project" > "$RUNNER_TEMP/demo.txt" 2>&1
  echo "demo $project (not in main's tsrs -b): exit=$? errors=$(grep -c 'error TS' "$RUNNER_TEMP/demo.txt")"
done
for project in neon cloudflare; do
  /usr/bin/time -f "%M KB %e s" node_modules/.bin/tsrs --noEmit --noCheck false -p "submodules/distilled/packages/$project" > "$RUNNER_TEMP/distilled.txt" 2> "$RUNNER_TEMP/distilled.time"
  echo "distilled $project with checking on (main ran it with noCheck): exit=$? errors=$(grep -c 'error TS' "$RUNNER_TEMP/distilled.txt") $(tail -1 "$RUNNER_TEMP/distilled.time")"
done
exit "$missed"
