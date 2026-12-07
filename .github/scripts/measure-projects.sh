#!/bin/bash
set -u
par=$1
list=$2
logs=$RUNNER_TEMP/tsrs-projects-$par
mkdir -p "$logs"
xargs -P "$par" -I{} sh -c 'node_modules/.bin/tsrs --noEmit -p "$1" > "$2/$(echo "$1" | tr / _).log" 2>&1; echo "$? $1"' _ {} "$logs" < "$list" > "$logs/exit.txt"
failed=$(grep -vc '^0 ' "$logs/exit.txt")
echo "projects=$(wc -l < "$list") failed=$failed errors=$(cat "$logs"/*.log | grep -c 'error TS')"
grep -v '^0 ' "$logs/exit.txt" | head -40
[ "$failed" = 0 ]
