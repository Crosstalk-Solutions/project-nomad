#!/usr/bin/env bash

set -euo pipefail

if [[ -e /var/lib/nomad-firstboot/completed || -e /run/nomad-firstboot/release-console ]]; then
  /usr/bin/systemctl --no-block start getty@tty1.service
fi
