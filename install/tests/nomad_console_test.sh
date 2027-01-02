#!/bin/bash
#
# Tests for nomad_console.sh. docker and the helper scripts are replaced with
# stubs, so no Docker or network is needed. Must run as root, like the console.
#
# Usage:  sudo bash install/tests/nomad_console_test.sh

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0

cp "${SCRIPT_DIR}/../nomad_console.sh" "$work/"
for helper in start stop update; do
  echo "echo ran-$helper; exit \${HELPER_EXIT:-0}" > "$work/${helper}_nomad.sh"
done
mkdir "$work/bin"
cat > "$work/bin/docker" <<'STUB'
#!/bin/bash
[[ -z "${DOCKER_DOWN:-}" ]] || exit 1
case "$1 $2" in
  "ps -a") printf 'nomad_admin\nnomad_mysql\n' ;;
  "ps --filter") echo nomad_admin ;;
  "port nomad_admin") echo 0.0.0.0:9090 ;;
esac
STUB
chmod +x "$work/bin/docker"

# check <description> <expected text> <keys> [VAR=value...]
check() {
  local description="$1" expected="$2" keys="$3" output
  shift 3
  output=$(printf '%b' "$keys" | env PATH="$work/bin:$PATH" "$@" timeout 10 bash "$work/nomad_console.sh" 2>&1)
  if grep -Fq -- "$expected" <<< "$output"; then
    printf 'ok - %s\n' "$description"
  else
    printf 'not ok - %s\n%s\n' "$description" "$output"
    failures=$((failures + 1))
  fi
}

check "counts running containers" "1 of 2 containers running" 'q\n'
check "shows the published port" "http://localhost:9090" 'q\n'
check "1 runs the start script" "ran-start" '1\n\nq\n'
check "2 runs the stop script" "ran-stop" '2\n\nq\n'
check "3 runs the update script" "ran-update" '3\n\nq\n'
check "reports a failed helper" "stop_nomad.sh failed" '2\n\nq\n' HELPER_EXIT=1
check "reports unreachable Docker" "Cannot reach Docker" 'q\n' DOCKER_DOWN=1

if printf '' | PATH="$work/bin:$PATH" timeout 10 bash "$work/nomad_console.sh" >/dev/null 2>&1; then
  echo "ok - exits when input ends"
else
  echo "not ok - exits when input ends"
  failures=$((failures + 1))
fi

[[ "$failures" -eq 0 ]]
