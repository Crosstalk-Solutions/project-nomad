#!/bin/bash

# Project NOMAD Console
# Terminal menu around the start, stop and update helper scripts in this directory.

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

RESET='' AMBER='' RUST='' GREEN='' RED=''
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  RESET=$'\033[0m' AMBER=$'\033[1;33m' RUST=$'\033[33m' GREEN=$'\033[1;32m' RED=$'\033[1;31m'
fi

row() {
  printf '%s|%s%-62s%s|%s\n' "$RUST" "${2:-$AMBER}" "$1" "$RUST" "$RESET"
}

rule() {
  printf '%s+--------------------------------------------------------------+%s\n' "$RUST" "$RESET"
}

draw() {
  local all running total up port ip color=$GREEN

  if [[ -t 1 ]]; then clear; fi
  rule
  row "  N.O.M.A.D.  //  OFFLINE ARCHIVE CONSOLE             TYPE II"
  rule
  row "       ________________________________________________"
  row "      | A |  KNOWLEDGE / MAPS / AI               C-90  |"
  row "      |    .-----.    ____________________    .-----.  |"
  row "      |   (  -O-  )  |########::::::......|  (  -O-  ) |"
  row "      |    '-----'   |____________________|   '-----'  |"
  row "      |________\\    o    ==============    o    /______|"
  rule

  if ! all=$(docker ps -a --filter "name=^nomad_" --format "{{.Names}}" 2>/dev/null) ||
     ! running=$(docker ps --filter "name=^nomad_" --format "{{.Names}}" 2>/dev/null); then
    row "  POWER  [!] Cannot reach Docker. Is it running?" "$RED"
  else
    total=$(grep -c . <<< "$all")
    up=$(grep -c . <<< "$running")
    if [[ "$up" -lt "$total" || "$total" -eq 0 ]]; then color=$RED; fi
    row "  POWER  $up of $total containers running" "$color"
    port=$(docker port nomad_admin 8080/tcp 2>/dev/null | head -n 1 | sed 's/.*://')
    if [[ -n "$port" ]]; then
      ip=$(hostname -I 2>/dev/null | awk '{print $1}')
      row "  LINE   http://localhost:$port"
      if [[ -n "$ip" ]]; then row "         http://$ip:$port"; fi
    fi
  fi

  rule
  row "  [1] PLAY    Start all containers"
  row "  [2] STOP    Stop all containers"
  row "  [3] REC     Update the Command Center"
  row "  [q] EJECT   Quit"
  rule
}

run_helper() {
  bash "${script_dir}/$1" || printf '%s%s failed, see the output above.%s\n' "$RED" "$1" "$RESET"
  read -r -p "Press Enter to return to the console."
}

if [[ "$EUID" -ne 0 ]]; then
  echo "The NOMAD console needs root. Please run: sudo bash $0" >&2
  exit 1
fi

while draw; read -r -p "SELECT > " choice; do
  echo ""
  case "$choice" in
    1) run_helper start_nomad.sh ;;
    2) run_helper stop_nomad.sh ;;
    3) run_helper update_nomad.sh ;;
    q|Q) exit 0 ;;
  esac
done
