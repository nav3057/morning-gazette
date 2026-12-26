"""macOS launchd scheduler for daily automatic printing."""

from __future__ import annotations

import datetime as dt
import plistlib
import shutil
import subprocess
from pathlib import Path

from .config import PROJECT_ROOT, GazetteConfig

LAUNCH_AGENT_LABEL = "com.morninggazette.daily"
PLIST_PATH = Path.home() / "Library" / "LaunchAgents" / f"{LAUNCH_AGENT_LABEL}.plist"
ONCE_LABEL = "com.morninggazette.once"
ONCE_PLIST_PATH = Path.home() / "Library" / "LaunchAgents" / f"{ONCE_LABEL}.plist"


def _find_uv() -> str:
    found = shutil.which("uv")
    if found:
        return found
    fallback = Path.home() / ".local" / "bin" / "uv"
    if fallback.exists():
        return str(fallback)
    raise RuntimeError("Could not locate `uv` binary for launchd.")


def build_plist(config: GazetteConfig) -> dict:
    uv_bin = _find_uv()
    logs_dir = PROJECT_ROOT / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)

    subcommand = "print" if config.auto_print else "generate"

    return {
        "Label": LAUNCH_AGENT_LABEL,
        "ProgramArguments": [
            uv_bin,
            "run",
            "--project",
            str(PROJECT_ROOT),
            "morning-gazette",
            subcommand,
        ],
        "WorkingDirectory": str(PROJECT_ROOT),
        "StartCalendarInterval": {
            "Hour": config.schedule_hour,
            "Minute": config.schedule_minute,
        },
        "StandardOutPath": str(logs_dir / "launchd.log"),
        "StandardErrorPath": str(logs_dir / "launchd.err.log"),
        "EnvironmentVariables": {
            "PATH": f"{Path.home() / '.local/bin'}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
        },
    }


def install_schedule(config: GazetteConfig) -> Path:
    """Write and load the macOS LaunchAgent plist."""
    PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    plist_data = build_plist(config)

    # Unload existing agent if loaded
    subprocess.run(["launchctl", "unload", str(PLIST_PATH)], capture_output=True, check=False)

    with PLIST_PATH.open("wb") as fh:
        plistlib.dump(plist_data, fh)

    res = subprocess.run(["launchctl", "load", str(PLIST_PATH)], capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"launchctl load failed: {res.stderr.strip()}")
    return PLIST_PATH


def install_one_time_schedule(config: GazetteConfig, run_dt: dt.datetime) -> Path:
    """Install a one-time macOS LaunchAgent for `run_dt` that cleans itself up after running."""
    import shlex

    uv_bin = _find_uv()
    logs_dir = PROJECT_ROOT / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    subcommand = "print" if config.auto_print else "generate"

    cmd_str = (
        f"{shlex.quote(uv_bin)} run --project {shlex.quote(str(PROJECT_ROOT))} "
        f"morning-gazette {subcommand}; "
        f"launchctl unload {shlex.quote(str(ONCE_PLIST_PATH))} 2>/dev/null; "
        f"rm -f {shlex.quote(str(ONCE_PLIST_PATH))}"
    )

    plist_data = {
        "Label": ONCE_LABEL,
        "ProgramArguments": ["/bin/zsh", "-c", cmd_str],
        "WorkingDirectory": str(PROJECT_ROOT),
        "StartCalendarInterval": {
            "Month": run_dt.month,
            "Day": run_dt.day,
            "Hour": run_dt.hour,
            "Minute": run_dt.minute,
        },
        "StandardOutPath": str(logs_dir / "launchd-once.log"),
        "StandardErrorPath": str(logs_dir / "launchd-once.err.log"),
        "EnvironmentVariables": {
            "PATH": f"{Path.home() / '.local/bin'}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
        },
    }

    ONCE_PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["launchctl", "unload", str(ONCE_PLIST_PATH)], capture_output=True, check=False)
    with ONCE_PLIST_PATH.open("wb") as fh:
        plistlib.dump(plist_data, fh)
    res = subprocess.run(
        ["launchctl", "load", str(ONCE_PLIST_PATH)], capture_output=True, text=True, check=False
    )
    if res.returncode != 0:
        raise RuntimeError(f"launchctl load failed: {res.stderr.strip()}")
    return ONCE_PLIST_PATH


def uninstall_schedule() -> bool:
    """Unload and remove any Morning Gazette LaunchAgent plists."""
    removed = False
    for p in (PLIST_PATH, ONCE_PLIST_PATH):
        if p.exists():
            subprocess.run(["launchctl", "unload", str(p)], capture_output=True, check=False)
            p.unlink(missing_ok=True)
            removed = True
    return removed


def schedule_status() -> str:
    """Return human-readable launchd status."""
    lines: list[str] = []
    res = subprocess.run(["launchctl", "list"], capture_output=True, text=True, check=False)
    loaded_list = res.stdout or ""

    if PLIST_PATH.exists():
        with PLIST_PATH.open("rb") as fh:
            data = plistlib.load(fh)
        cal = data.get("StartCalendarInterval", {})
        state = "Active" if LAUNCH_AGENT_LABEL in loaded_list else "Not loaded"
        lines.append(
            f"[Daily]    {state} — every day at {int(cal.get('Hour', 7)):02d}:{int(cal.get('Minute', 0)):02d} ({PLIST_PATH})"
        )

    if ONCE_PLIST_PATH.exists():
        with ONCE_PLIST_PATH.open("rb") as fh:
            data = plistlib.load(fh)
        cal = data.get("StartCalendarInterval", {})
        state = "Active" if ONCE_LABEL in loaded_list else "Not loaded"
        lines.append(
            f"[One-Time] {state} — {int(cal.get('Month', 1)):02d}/{int(cal.get('Day', 1)):02d} at "
            f"{int(cal.get('Hour', 7)):02d}:{int(cal.get('Minute', 0)):02d} ({ONCE_PLIST_PATH})"
        )

    if not lines:
        return "No schedule installed."
    return "\n".join(lines)
