"""Install the daily benchmark in the current macOS user's launchd session."""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

os.umask(0o077)
UI = Path(__file__).resolve().parents[1]
archive = Path.home() / ".config/selfie-cloud/usage"
label = "dev.selfie.project-usage"
domain = f"gui/{os.getuid()}"
runner = archive / "collector"
(runner / "scripts").mkdir(parents=True, exist_ok=True)
# Keep scheduled collection working when the source checkout changes branch.
shutil.copyfile(UI / "scripts/project-usage.py", runner / "scripts/project-usage.py")
shutil.copyfile(UI / "wrangler.toml", runner / "wrangler.toml")
agent = Path.home() / "Library/LaunchAgents" / f"{label}.plist"
agent.parent.mkdir(parents=True, exist_ok=True)
with agent.open("wb") as out:
    plistlib.dump({
        "Label": label, "ProgramArguments": [sys.executable, str(runner / "scripts/project-usage.py")],
        "EnvironmentVariables": {"PATH": os.environ["PATH"], "SELFIE_USAGE_WRANGLER_DIR": str(UI)},
        "RunAtLoad": True, "StartInterval": 3600, "ProcessType": "Background",
        "StandardOutPath": str(archive / "collector.log"), "StandardErrorPath": str(archive / "collector.log"),
    }, out)
if subprocess.run(["launchctl", "print", f"{domain}/{label}"], capture_output=True).returncode == 0:
    subprocess.run(["launchctl", "bootout", f"{domain}/{label}"], check=True)
subprocess.run(["launchctl", "bootstrap", domain, str(agent)], check=True)
print(f"Installed {label}. Daily records are under {archive}.")
