"""macOS CUPS printing wrapper for The Morning Gazette."""

from __future__ import annotations

import subprocess
from pathlib import Path

from .config import GazetteConfig


def list_printers() -> str:
    """Return output of `lpstat -p -d`."""
    res = subprocess.run(["lpstat", "-p", "-d"], capture_output=True, text=True, check=False)
    return (res.stdout or res.stderr).strip()


def print_pdf(pdf_path: Path, config: GazetteConfig, dry_run: bool = False) -> list[str]:
    """Send the rendered 2-page PDF to the configured macOS printer via `lp`."""
    if not pdf_path.exists():
        raise FileNotFoundError(f"PDF not found: {pdf_path}")

    page_size = "Letter" if config.paper_size.strip().lower() == "letter" else "A4"

    cmd = ["lp"]
    if config.printer_name:
        cmd += ["-d", config.printer_name]
    if config.copies > 1:
        cmd += ["-n", str(config.copies)]

    cmd += ["-o", f"PageSize={page_size}"]

    if config.duplex:
        cmd += ["-o", "Duplex=DuplexNoTumble", "-o", "sides=two-sided-long-edge"]
    else:
        cmd += ["-o", "Duplex=None", "-o", "sides=one-sided"]

    if config.grayscale:
        cmd += ["-o", "ColorModel=Gray"]

    cmd += ["-o", "fit-to-page", "-t", f"Morning Gazette - {pdf_path.stem}", str(pdf_path)]

    if dry_run:
        return cmd

    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Printing failed (code {res.returncode}): {res.stderr.strip()}")
    return cmd
