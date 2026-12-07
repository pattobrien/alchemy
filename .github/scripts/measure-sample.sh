failed=0

sample() {
  local name=$1
  shift
  (
    set +e +o pipefail
    while :; do
      ps -eo pid=,rss=,args= --sort=-rss | grep -v -e --token | head -12
      echo ---
      sleep 0.25
    done
  ) > "$RUNNER_TEMP/procs-$name.txt" 2>/dev/null &
  local sampler=$!
  node "$MEASURE" "$@" > "$RUNNER_TEMP/out-$name.txt" 2>&1 || failed=1
  kill "$sampler"
  wait "$sampler" 2>/dev/null || true
  echo "== $name"
  tail -5 "$RUNNER_TEMP/out-$name.txt"
  {
    echo "  - $name: $(grep -c -E ': (error|warning) ' "$RUNNER_TEMP/out-$name.txt") diagnostics, $(grep -c -E 'TS[0-9]{4,5}' "$RUNNER_TEMP/out-$name.txt") TS; $(grep -o -E 'Found [0-9]+ warnings? and [0-9]+ errors?' "$RUNNER_TEMP/out-$name.txt" | tail -1)"
    awk '$0 != "---" { pid = $1; rss = $2; $1 = ""; $2 = ""; if (rss > max[pid]) { max[pid] = rss; cmd[pid] = substr($0, 3, 120) } } END { for (p in max) printf "%d\t%.2f GB %s\n", max[p], max[p] / 1048576, cmd[p] }' "$RUNNER_TEMP/procs-$name.txt" | sort -rn | head -5 | cut -f2 | sed 's/^/    - /'
  } >> "$GITHUB_STEP_SUMMARY"
}
