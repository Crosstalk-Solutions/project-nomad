import tempfile
import unittest
from pathlib import Path

from iso_tools import patch_grub, select_image, verify_boot_report


class IsoToolsTests(unittest.TestCase):
    def test_selects_latest_matching_server_image(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            sums = Path(temp_dir) / "SHA256SUMS"
            sums.write_text(
                "a" * 64
                + " *ubuntu-24.04.3-live-server-amd64.iso\n"
                + "b" * 64
                + " *ubuntu-24.04.5-live-server-amd64.iso\n"
                + "c" * 64
                + " *ubuntu-24.04.5-desktop-amd64.iso\n",
                encoding="utf-8",
            )

            self.assertEqual(
                ("b" * 64, "ubuntu-24.04.5-live-server-amd64.iso"),
                select_image("24.04", sums),
            )

    def test_does_not_match_another_series(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            sums = Path(temp_dir) / "SHA256SUMS"
            sums.write_text(
                "a" * 64 + " *ubuntu-26.04-live-server-amd64.iso\n",
                encoding="utf-8",
            )

            with self.assertRaisesRegex(ValueError, "No Ubuntu Server"):
                select_image("24.04", sums)

    def test_patches_grub_kernel_line_and_preserves_other_entries(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "grub.cfg"
            target = Path(temp_dir) / "grub-nomad.cfg"
            source.write_text(
                "menuentry 'Try or Install Ubuntu Server' {\n"
                "  linux /casper/vmlinuz --- quiet\n"
                "  initrd /casper/initrd\n"
                "}\n",
                encoding="utf-8",
            )

            patch_grub(source, target)

            result = target.read_text(encoding="utf-8")
            self.assertIn(r"autoinstall ds=nocloud\;s=/cdrom/nocloud/ ---", result)
            self.assertIn("initrd /casper/initrd", result)

    def test_rejects_grub_config_without_server_kernel_entry(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "grub.cfg"
            target = Path(temp_dir) / "grub-nomad.cfg"
            source.write_text("menuentry 'Other' {\n}\n", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "No /casper/vmlinuz"):
                patch_grub(source, target)

    def test_requires_both_firmware_boot_entries(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report = Path(temp_dir) / "boot-report.txt"
            report.write_text(
                "El Torito boot img : 1 BIOS\n"
                "El Torito boot img : 2 UEFI\n",
                encoding="utf-8",
            )
            verify_boot_report(report)

            report.write_text("El Torito boot img : 1 BIOS\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "UEFI"):
                verify_boot_report(report)


if __name__ == "__main__":
    unittest.main()
