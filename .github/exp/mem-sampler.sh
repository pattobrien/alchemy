#!/usr/bin/env bash
out="$1"
while true; do
  awk -v now="$(date +%s)" '/^MemTotal/{t=$2}/^MemAvailable/{a=$2}END{print now, t-a}' /proc/meminfo >> "$out"
  sleep 1
done
