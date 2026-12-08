#!/usr/bin/env python3

import argparse
import json
import re
import sys
from pathlib import Path

import jsonschema
import yaml


AUTOINSTALL_DOC = (
    "https://canonical-subiquity.readthedocs-hosted.com/en/latest/"
    "reference/autoinstall-reference.html"
)
REQUIRED_INTERACTIVE_SECTIONS = {"identity", "network", "storage"}
SOURCE_ID = "ubuntu-server-minimal"


def select_image(series: str, sums_path: Path) -> tuple[str, str]:
    pattern = re.compile(
        rf"\*?ubuntu-{re.escape(series)}(?:\.\d+)?-live-server-amd64\.iso\Z"
    )
    matches: list[tuple[tuple[int, ...], str, str]] = []

    for line in sums_path.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) != 2:
            continue
        checksum, filename = parts
        filename = filename.removeprefix("*")
        match = pattern.fullmatch(filename)
        if not match:
            continue

        release_suffix = filename.removeprefix(f"ubuntu-{series}").split(
            "-live-server-amd64.iso", maxsplit=1
        )[0]
        version = tuple(int(part) for part in release_suffix.lstrip(".").split(".") if part)
        matches.append((version, checksum, filename))

    if not matches:
        raise ValueError(f"No Ubuntu Server AMD64 ISO found for series {series}")

    _, checksum, filename = max(matches, key=lambda match: match[0])
    if not re.fullmatch(r"[a-fA-F0-9]{64}", checksum):
        raise ValueError(f"Invalid SHA-256 entry for {filename}")
    return checksum.lower(), filename


def source_ids(source_path: Path) -> set[str]:
    document = yaml.safe_load(source_path.read_text(encoding="utf-8"))
    sources = document.get("sources") if isinstance(document, dict) else document

    if isinstance(sources, dict):
        entries = list(sources.values())
    elif isinstance(sources, list):
        entries = sources
    else:
        raise ValueError("Unexpected casper/install-sources.yaml structure")

    ids = {
        entry["id"]
        for entry in entries
        if isinstance(entry, dict) and isinstance(entry.get("id"), str)
    }
    if not ids:
        raise ValueError("No installation source IDs found in casper/install-sources.yaml")
    return ids


def validate_autoinstall(config_path: Path, schema_path: Path, source_path: Path) -> None:
    text = config_path.read_text(encoding="utf-8")
    document = yaml.safe_load(text)
    if not isinstance(document, dict) or not isinstance(document.get("autoinstall"), dict):
        raise ValueError("Autoinstall user-data must contain a top-level autoinstall mapping")

    if AUTOINSTALL_DOC not in text:
        raise ValueError(f"Autoinstall configuration must reference {AUTOINSTALL_DOC}")

    config = document["autoinstall"]
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    jsonschema.validate(instance=config, schema=schema)

    if config.get("source", {}).get("id") != SOURCE_ID:
        raise ValueError(f"Autoinstall source must be {SOURCE_ID}")
    if SOURCE_ID not in source_ids(source_path):
        raise ValueError(f"{SOURCE_ID} is absent from the source ISO")

    interactive_sections = set(config.get("interactive-sections", []))
    missing_sections = REQUIRED_INTERACTIVE_SECTIONS - interactive_sections
    if missing_sections:
        raise ValueError(
            "Missing interactive installer sections: "
            + ", ".join(sorted(missing_sections))
        )

    if config.get("storage") not in ({}, None):
        raise ValueError("Autoinstall must not preselect or configure installation disks")

    identity = config.get("identity", {})
    if identity.get("username") or identity.get("password"):
        raise ValueError("Autoinstall must not prefill a username or password")


def patch_grub(input_path: Path, output_path: Path) -> None:
    lines = input_path.read_text(encoding="utf-8").splitlines()
    linux_line = re.compile(r"^(\s*linux(?:efi)?\s+/casper/(?:hwe-)?vmlinuz\b)(.*)$")
    patched = 0
    output: list[str] = []

    for line in lines:
        match = linux_line.match(line)
        if not match:
            output.append(line)
            continue

        if "autoinstall" in line or "ds=nocloud" in line:
            raise ValueError("The original GRUB entry already contains an Autoinstall source")

        prefix, arguments = match.groups()
        autoinstall_args = r" autoinstall ds=nocloud\;s=/cdrom/nocloud/"
        separator = re.search(r"\s---(?=\s|$)", arguments)
        if separator:
            arguments = (
                arguments[: separator.start()]
                + autoinstall_args
                + arguments[separator.start() :]
            )
        else:
            arguments += autoinstall_args
        output.append(prefix + arguments)
        patched += 1

    if patched == 0:
        raise ValueError("No /casper/vmlinuz GRUB boot entries were found")

    output_path.write_text("\n".join(output) + "\n", encoding="utf-8")


def verify_boot_report(report_path: Path) -> None:
    report = report_path.read_text(encoding="utf-8", errors="replace")
    if not re.search(r"\bBIOS\b", report, re.IGNORECASE):
        raise ValueError("ISO has no BIOS El Torito boot entry")
    if not re.search(r"\bUEFI\b", report, re.IGNORECASE):
        raise ValueError("ISO has no UEFI El Torito boot entry")


def main() -> int:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)

    select_parser = subparsers.add_parser("select-image")
    select_parser.add_argument("series")
    select_parser.add_argument("sums", type=Path)

    validate_parser = subparsers.add_parser("validate")
    validate_parser.add_argument("config", type=Path)
    validate_parser.add_argument("schema", type=Path)
    validate_parser.add_argument("sources", type=Path)

    patch_parser = subparsers.add_parser("patch-grub")
    patch_parser.add_argument("input", type=Path)
    patch_parser.add_argument("output", type=Path)

    report_parser = subparsers.add_parser("verify-boot-report")
    report_parser.add_argument("report", type=Path)

    args = parser.parse_args()
    try:
        if args.command == "select-image":
            checksum, filename = select_image(args.series, args.sums)
            print(checksum, filename)
        elif args.command == "validate":
            validate_autoinstall(args.config, args.schema, args.sources)
        elif args.command == "patch-grub":
            patch_grub(args.input, args.output)
        elif args.command == "verify-boot-report":
            verify_boot_report(args.report)
    except (OSError, ValueError, jsonschema.ValidationError, yaml.YAMLError) as exc:
        print(f"ISO validation failed: {exc}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
