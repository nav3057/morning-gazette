"""Privacy, secret hygiene, .gitignore, and Kindle sender credential tests."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml

from morning_gazette.kindle_sender import send_epub_to_kindle

PROJECT_ROOT = Path(__file__).resolve().parents[1]

SCAN_DIRS = [
    "src",
    "registries",
    "scripts",
    "tests",
    "web/public",
    "web/src",
    "docs",
    "extension",
    ".github",
]
SCAN_FILES = [
    "README.md",
    "CONTEXT.md",
    "AGENTS.md",
    "config.example.yaml",
    ".env.example",
]

# Allowed generic documentation/test placeholders (never real personal addresses)
ALLOWED_PLACEHOLDER_EMAILS = {
    "alex@gmail.com",
    "alex-gazette@kindle.com",
    "reader1@gmail.com",
    "reader1@kindle.com",
    "reader2@gmail.com",
    "reader2@kindle.com",
    "alice@example.com",
    "leak@example.com",
    "user@example.org",
    "private.reader@example.net",
    "reader.kindle@example.com",
    "noreply@example.com",
}

ALLOWED_SYNTHETIC_PATH_SEGMENTS = {"alice", "bob", "fake", "testuser"}

EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
UNIX_HOME_RE = re.compile(r"/(?:Users|home)/([A-Za-z0-9._-]+)")
WIN_HOME_RE = re.compile(r"[A-Za-z]:\\(?:Users|home)\\([A-Za-z0-9._-]+)")
SECRET_PREFIX_RE = re.compile(
    r"\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|xox[bp]-[A-Za-z0-9-]{10,})\b"
)


def _iter_tracked_like_files() -> list[Path]:
    files: list[Path] = []
    for rel_file in SCAN_FILES:
        p = PROJECT_ROOT / rel_file
        if p.exists() and p.is_file():
            files.append(p)
    for rel_dir in SCAN_DIRS:
        d = PROJECT_ROOT / rel_dir
        if not d.exists():
            continue
        for p in sorted(d.rglob("*")):
            if not p.is_file():
                continue
            if any(part in {"__pycache__", ".pytest_cache", "node_modules", "dist"} for part in p.parts):
                continue
            if p.suffix in {".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff2", ".mp3", ".wav", ".epub", ".mobi"}:
                continue
            files.append(p)
    return files


def _load_local_sensitive_tokens() -> list[str]:
    """Read local config.yaml / .env strictly in memory to ensure zero leakage into tracked files."""
    tokens: list[str] = []
    cfg = PROJECT_ROOT / "config.yaml"
    if cfg.exists():
        try:
            raw = yaml.safe_load(cfg.read_text(encoding="utf-8")) or {}
            for r in raw.get("readers") or []:
                if not isinstance(r, dict):
                    continue
                for k in ("gmail_address", "kindle_email", "email", "address", "home_address", "street"):
                    val = str(r.get(k) or "").strip()
                    if len(val) >= 6:
                        tokens.append(val)
        except Exception:
            pass
    env_file = PROJECT_ROOT / ".env"
    if env_file.exists():
        try:
            for line in env_file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                _, val = line.split("=", 1)
                val = val.strip().strip("\"'")
                if len(val) >= 12:
                    tokens.append(val)
        except Exception:
            pass
    return tokens


def test_gitignore_covers_sensitive_and_generated_paths() -> None:
    gi_path = PROJECT_ROOT / ".gitignore"
    assert gi_path.exists()
    lines = {line.strip() for line in gi_path.read_text(encoding="utf-8").splitlines() if line.strip()}
    required = {
        ".env",
        ".env.*",
        "!.env.example",
        "config.yaml",
        "seen_articles.json",
        "feedback.json",
        "editions/",
        "logs/",
        "web/node_modules/",
        "web/dist/",
        ".venv/",
    }
    missing = required - lines
    assert not missing, f".gitignore missing required entries: {sorted(missing)}"


def test_tracked_files_contain_no_pii_local_paths_or_secrets() -> None:
    sensitive_tokens = _load_local_sensitive_tokens()
    findings: list[str] = []

    for path in _iter_tracked_like_files():
        rel = str(path.relative_to(PROJECT_ROOT))
        text = path.read_text(encoding="utf-8", errors="ignore")

        for match in EMAIL_RE.findall(text):
            low = match.lower()
            if low in ALLOWED_PLACEHOLDER_EMAILS or low.endswith(("@example.com", "@example.org", "@example.net")):
                continue
            findings.append(f"{rel}: unexpected email domain/address ({low.split('@')[-1]})")

        for user_seg in UNIX_HOME_RE.findall(text):
            if user_seg not in ALLOWED_SYNTHETIC_PATH_SEGMENTS:
                findings.append(f"{rel}: local Unix home path detected")

        for user_seg in WIN_HOME_RE.findall(text):
            if user_seg not in ALLOWED_SYNTHETIC_PATH_SEGMENTS:
                findings.append(f"{rel}: local Windows home path detected")

        if SECRET_PREFIX_RE.search(text):
            findings.append(f"{rel}: secret API/token prefix detected")

        lower_text = text.lower()
        for tok in sensitive_tokens:
            if tok.lower() in lower_text:
                findings.append(f"{rel}: matched sensitive local config/.env value (len={len(tok)})")

    assert not findings, "Privacy/secret hygiene violations:\n" + "\n".join(findings)


def test_kindle_sender_requires_configured_sender_email(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    dummy_epub = tmp_path / "sample.epub"
    dummy_epub.write_bytes(b"PK\x03\x04dummy")

    for var in ("KINDLE_SMTP_EMAIL", "GMAIL_SENDER_EMAIL", "NAV_GMAIL_APP_EMAIL"):
        monkeypatch.delenv(var, raising=False)

    with pytest.raises(ValueError, match="Sender email is not configured"):
        send_epub_to_kindle(
            epub_path=dummy_epub,
            kindle_email="reader@example.com",
            reader_name="Reader",
            sender_email=None,
            dry_run=True,
        )
