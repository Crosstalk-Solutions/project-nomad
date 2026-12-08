#!/usr/bin/env bash

set -Eeuo pipefail

readonly script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly repository_root="$(cd -- "$script_dir/../.." && pwd)"
readonly signing_key_fingerprint="843938DF228D22F7B3742BC0D94AA3F0EFE21092"
readonly signing_key_url="https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x${signing_key_fingerprint}"

usage() {
  echo "Usage: $0 <24.04|26.04> [output-directory]" >&2
}

if [[ $# -lt 1 || $# -gt 2 ]]; then
  usage
  exit 2
fi

series="$1"
case "$series" in
  24.04) subiquity_branch="noble" ;;
  26.04) subiquity_branch="resolute" ;;
  *)
    usage
    echo "Unsupported Ubuntu series: $series" >&2
    exit 2
    ;;
esac

output_dir="${2:-${OUTPUT_DIR:-${repository_root}/build/nomad-iso}}"
mkdir -p "$output_dir"
output_dir="$(cd -- "$output_dir" && pwd)"

for command in curl gpg sha256sum xorriso python3; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Required build tool is missing: $command" >&2
    exit 1
  fi
done

python3 -c 'import jsonschema, yaml' || {
  echo "Python packages python3-jsonschema and python3-yaml are required." >&2
  exit 1
}

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

release_url="https://releases.ubuntu.com/${series}"
curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
  "${release_url}/SHA256SUMS" -o "${work_dir}/SHA256SUMS"
curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
  "${release_url}/SHA256SUMS.gpg" -o "${work_dir}/SHA256SUMS.gpg"

export GNUPGHOME="${work_dir}/gnupg"
mkdir -m 0700 "$GNUPGHOME"
curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
  "$signing_key_url" -o "${work_dir}/ubuntu-cdimage-signing-key.asc"

actual_fingerprint="$(
  gpg --batch --show-keys --with-colons "${work_dir}/ubuntu-cdimage-signing-key.asc" \
    | awk -F: '$1 == "fpr" { print $10; exit }'
)"
if [[ "$actual_fingerprint" != "$signing_key_fingerprint" ]]; then
  echo "Ubuntu CD image signing key fingerprint mismatch." >&2
  exit 1
fi

gpg --batch --import "${work_dir}/ubuntu-cdimage-signing-key.asc"
gpg --batch --verify "${work_dir}/SHA256SUMS.gpg" "${work_dir}/SHA256SUMS"

read -r iso_checksum iso_filename < <(
  python3 "$script_dir/iso_tools.py" select-image "$series" "${work_dir}/SHA256SUMS"
)
iso_path="${work_dir}/${iso_filename}"
curl --fail --location --retry 5 --retry-all-errors --retry-delay 2 \
  "${release_url}/${iso_filename}" -o "$iso_path"
printf '%s  %s\n' "$iso_checksum" "$iso_path" | sha256sum --check --status
echo "Verified official Ubuntu ISO checksum: ${iso_filename}"

schema_url="https://raw.githubusercontent.com/canonical/subiquity/ubuntu/${subiquity_branch}/autoinstall-schema.json"
curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
  "$schema_url" -o "${work_dir}/autoinstall-schema.json"

xorriso -osirrox on -indev "$iso_path" \
  -extract /casper/install-sources.yaml "${work_dir}/install-sources.yaml"
xorriso -osirrox on -indev "$iso_path" \
  -extract /boot/grub/grub.cfg "${work_dir}/grub.cfg"
xorriso -indev "$iso_path" -report_el_torito plain \
  >"${work_dir}/original-boot-report.txt" 2>&1

python3 "$script_dir/iso_tools.py" validate \
  "$script_dir/autoinstall-user-data.yaml" \
  "${work_dir}/autoinstall-schema.json" \
  "${work_dir}/install-sources.yaml"
python3 "$script_dir/iso_tools.py" verify-boot-report \
  "${work_dir}/original-boot-report.txt"
python3 "$script_dir/iso_tools.py" patch-grub \
  "${work_dir}/grub.cfg" "${work_dir}/grub-nomad.cfg"

output_iso="${output_dir}/project-nomad-ubuntu-${iso_filename#ubuntu-}"
xorriso -indev "$iso_path" -outdev "$output_iso" \
  -boot_image any replay \
  -map "${work_dir}/grub-nomad.cfg" /boot/grub/grub.cfg \
  -map "$script_dir/autoinstall-user-data.yaml" /nocloud/user-data \
  -map "$script_dir/meta-data" /nocloud/meta-data \
  -map "$script_dir/nomad-firstboot.sh" /nomad/nomad-firstboot.sh \
  -map "$script_dir/nomad-firstboot-restore-console.sh" /nomad/nomad-firstboot-restore-console.sh \
  -map "$script_dir/nomad-motd" /nomad/nomad-motd \
  -map "$script_dir/nomad-firstboot.service" /nomad/nomad-firstboot.service \
  -map "$repository_root/install/install_nomad.sh" /nomad/install_nomad.sh \
  -map "$repository_root/LICENSE" /nomad/LICENSE \
  -commit

xorriso -indev "$output_iso" -report_el_torito plain \
  >"${work_dir}/rebuilt-boot-report.txt" 2>&1
python3 "$script_dir/iso_tools.py" verify-boot-report \
  "${work_dir}/rebuilt-boot-report.txt"

xorriso -osirrox on -indev "$output_iso" \
  -extract /boot/grub/grub.cfg "${work_dir}/rebuilt-grub.cfg"
grep -Fq 'autoinstall ds=nocloud\;s=/cdrom/nocloud/' "${work_dir}/rebuilt-grub.cfg"

(cd "$output_dir" && sha256sum "$(basename "$output_iso")" >"$(basename "$output_iso").sha256")
echo "Built ISO: $output_iso"
echo "SHA-256: ${output_iso}.sha256"
