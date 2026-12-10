# Project NOMAD Ubuntu Server ISO

This directory builds a bootable Ubuntu Server AMD64 ISO that installs the minimal Ubuntu Server profile and starts the existing NOMAD installer after the first boot. The normal `install/install_nomad.sh` installation process is not changed.

## Build

The ISO build is intentionally manual. In GitHub Actions, run **Build NOMAD Ubuntu Server ISO** and select Ubuntu 26.04 (default) or Ubuntu 24.04. The workflow discovers the newest matching Server ISO in the selected official Ubuntu release directory, downloads it during the build, verifies the signed `SHA256SUMS` file with the pinned Ubuntu CD Image Automatic Signing Key, and checks the ISO's SHA-256 digest.

The build inspects `casper/install-sources.yaml` in the downloaded ISO, validates the Autoinstall configuration against the Subiquity schema for that Ubuntu series, verifies BIOS and UEFI El Torito boot entries, and uses xorriso to replay the original boot configuration while adding the Autoinstall seed and NOMAD first-boot files. The resulting ISO and its `.sha256` file are published as a seven-day Actions artifact. The remastered ISO has a generated SHA-256 checksum; it is not signed by Canonical.

To run the build locally on Ubuntu with `curl`, `gnupg`, `python3-jsonschema`, `python3-yaml`, and `xorriso` installed:

```bash
bash install/iso/build-iso.sh 26.04
# or
bash install/iso/build-iso.sh 24.04 /tmp/nomad-iso
```

## Installation behavior

- Ubuntu's `ubuntu-server-minimal` source is selected.
- Storage, network, and identity remain interactive. No installation disk or partition layout is preselected.
- For an external-drive installation, select the external SSD in the Ubuntu storage screen and ensure its own EFI/bootloader is selected. Do not select or reuse the internal Windows disk's EFI partition. Back up important data before changing partitions.
- Ubuntu installation and NOMAD setup require internet access. No Docker images, AI models, maps, or offline knowledge resources are bundled.
- On the first installed-system boot, `nomad-firstboot.service` takes over tty1 from getty and runs the existing installer through a pseudo-terminal, preserving its license and installation prompts. The console is handed back after success or when the user declines the initial installer confirmation.
- Failed or interrupted NOMAD installations retry automatically after 30 seconds. A user cancellation is not treated as success; start it again with `sudo systemctl start nomad-firstboot.service` or reboot.
- The service writes `/var/lib/nomad-firstboot/completed` only after observing the installer's success message. It is skipped on subsequent boots after that marker exists. The installer and service display the server IP and dashboard URL.
- After logging in at the console or over SSH, Ubuntu's dynamic login message shows the current LAN address and dashboard URL, with instructions to connect from a device on the same network. DHCP addresses can change; configure a router DHCP reservation if you want a stable address. This is a local-network URL, not a public internet address.

## Verification

Pull requests run helper tests, validate Autoinstall against the Noble and Resolute Subiquity schemas, check shell syntax, and verify the systemd unit. Each manual ISO build additionally checks the actual ISO's source ID, boot entries, signature, checksum, and remastered boot metadata.

The workflow does not currently run QEMU installation tests: a reliable end-to-end test would need to drive Subiquity's intentionally interactive storage, network, and identity screens. The build's firmware metadata checks are automated; test release ISOs on representative BIOS and UEFI hardware before broad distribution.
