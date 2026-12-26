"""Send Morning Gazette .epub editions directly to @kindle.com via OAuth Gmail CLI or SMTP."""

from __future__ import annotations

import os
import shutil
import smtplib
import subprocess
from email.message import EmailMessage
from pathlib import Path


def send_epub_to_kindle(
    epub_path: Path,
    kindle_email: str,
    reader_name: str,
    sender_email: str | None = None,
    sender_app_password: str | None = None,
    dry_run: bool = False,
) -> str:
    """Email an .epub attachment to @kindle.com via OAuth `gmail` CLI (preferred) or SMTP fallback."""
    epub_path = Path(epub_path)
    if not epub_path.exists():
        raise FileNotFoundError(f"EPUB not found: {epub_path}")

    from_addr = (
        sender_email
        or os.getenv("KINDLE_SMTP_EMAIL")
        or os.getenv("GMAIL_SENDER_EMAIL")
        or os.getenv("NAV_GMAIL_APP_EMAIL")
        or ""
    ).strip()
    if not from_addr:
        raise ValueError(
            "Sender email is not configured. Set readers[].gmail_address in config.yaml "
            "or KINDLE_SMTP_EMAIL / GMAIL_SENDER_EMAIL in .env."
        )
    app_pw = (
        sender_app_password
        or os.getenv("KINDLE_SMTP_APP_PASSWORD")
        or os.getenv("GMAIL_APP_PASSWORD")
        or os.getenv("NAV_GMAIL_APP_PASSWORD")
        or ""
    ).strip()
    subject = f"The Morning Gazette — {reader_name}"
    body = f"Attached is today's Morning Gazette edition for {reader_name}."

    if dry_run:
        method = "SMTP" if app_pw else "OAuth Gmail CLI"
        return (
            f"[DRY RUN | {method}] Would send {epub_path.name} ({epub_path.stat().st_size} bytes) "
            f"from {from_addr} -> {kindle_email} ({reader_name})"
        )

    # Prefer OAuth `gmail` CLI when no SMTP App Password is set
    gmail_bin = shutil.which("gmail")
    if not app_pw and gmail_bin:
        env = dict(os.environ)
        env["AGY_ACCOUNT"] = from_addr
        res = subprocess.run(
            [
                gmail_bin,
                "mutate",
                "send-with-attachment",
                "--to",
                kindle_email,
                "--subject",
                subject,
                "--body",
                body,
                "--file",
                str(epub_path),
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if res.returncode != 0:
            err_msg = (res.stderr or res.stdout).strip()
            if "unattended" in err_msg.lower() or os.getenv("AGY_UNATTENDED"):
                draft_res = subprocess.run(
                    [
                        gmail_bin,
                        "mutate",
                        "create-draft",
                        "--to",
                        kindle_email,
                        "--subject",
                        subject,
                        "--body",
                        body,
                        "--file",
                        str(epub_path),
                    ],
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=30,
                    check=False,
                )
                if draft_res.returncode == 0:
                    return f"Created Gmail draft (unattended mode blocks direct send) ({from_addr} -> {kindle_email}): {epub_path.name}"
            raise RuntimeError(f"gmail CLI send failed ({from_addr} -> {kindle_email}): {err_msg}")
        return f"Sent via OAuth Gmail ({from_addr} -> {kindle_email}): {epub_path.name}"

    if not app_pw:
        raise RuntimeError(
            "Neither OAuth `gmail` CLI nor SMTP App Password is available. "
            "Connect Gmail in Plugins Manager or set KINDLE_SMTP_APP_PASSWORD in .env."
        )

    msg = EmailMessage()
    msg["From"] = from_addr
    msg["To"] = kindle_email
    msg["Subject"] = subject
    msg.set_content(body)
    msg.add_attachment(
        epub_path.read_bytes(),
        maintype="application",
        subtype="epub+zip",
        filename=epub_path.name,
    )

    with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=25) as smtp:
        smtp.login(from_addr, app_pw)
        smtp.send_message(msg)

    return f"Sent via SMTP ({from_addr} -> {kindle_email}): {epub_path.name}"
