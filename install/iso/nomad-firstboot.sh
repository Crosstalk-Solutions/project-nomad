#!/usr/bin/env bash

set -Eeuo pipefail

readonly installer=/opt/nomad-firstboot/install_nomad.sh
readonly state_dir=/var/lib/nomad-firstboot
readonly completed_marker="${state_dir}/completed"
readonly run_dir=/run/nomad-firstboot
readonly cancel_marker="${run_dir}/release-console"

if [[ -e "$completed_marker" ]]; then
  exit 0
fi

if [[ ! -x "$installer" ]]; then
  echo "NOMAD installer is missing or not executable: $installer" >&2
  exit 1
fi

mkdir -p "$run_dir"
rm -f "$cancel_marker"

echo "Waiting for internet access before starting the NOMAD installer..."
until curl --fail --silent --show-error --location --head --connect-timeout 10 --max-time 20 \
  https://raw.githubusercontent.com/Crosstalk-Solutions/project-nomad/main/install/install_nomad.sh \
  >/dev/null 2>&1; do
  echo "Internet access is required. Retrying in 30 seconds..."
  sleep 30
done

run_log="$(mktemp "${run_dir}/installer.XXXXXX")"
trap 'rm -f "$run_log"' EXIT

echo
echo "Starting the existing Project NOMAD installer. Follow its prompts below."
set +e
/usr/bin/script --quiet --return --flush --command "/bin/bash $installer" /dev/null \
  | /usr/bin/tee /dev/tty1 "$run_log"
pipeline_status=("${PIPESTATUS[@]}")
set -e

installer_status="${pipeline_status[0]}"
tee_status="${pipeline_status[1]}"

if grep -Fq "User chose not to continue with the installation." "$run_log"; then
  echo
  echo "NOMAD setup was cancelled. It can be retried with:"
  echo "  sudo systemctl start nomad-firstboot.service"
  touch "$cancel_marker"
  exit 0
fi

if [[ "$installer_status" -ne 0 || "$tee_status" -ne 0 ]] \
  || ! grep -Fq "Project NOMAD installation completed successfully!" "$run_log"; then
  echo
  echo "NOMAD installation did not complete successfully. It will retry automatically in 30 seconds."
  exit 1
fi

install -d -m 0755 "$state_dir"
printf 'completed_at=%s\n' "$(date --iso-8601=seconds)" > "${completed_marker}.tmp"
chmod 0644 "${completed_marker}.tmp"
mv "${completed_marker}.tmp" "$completed_marker"

local_ip_address="$(hostname -I | awk '{print $1}')"
echo
if [[ -n "$local_ip_address" ]]; then
  echo "Project NOMAD is installed."
  echo "Server IP: $local_ip_address"
  echo "Dashboard: http://${local_ip_address}:8080"
else
  echo "Project NOMAD is installed, but no server IP address could be determined."
  echo "Dashboard: http://localhost:8080"
fi
