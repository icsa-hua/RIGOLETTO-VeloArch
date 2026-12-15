"""VeloArch: analyse PyTorch models on accelerator hardware (roofline) and hand them to AIrchitec."""
from __future__ import annotations

import functools
import os
import subprocess
from pathlib import Path

__version__ = "2.1.0"

__all__ = ["__version__", "git_commit"]


@functools.lru_cache(maxsize=1)
def git_commit() -> str:
    """The commit VeloArch runs from: the short hash, with "-dirty" when tracked files differ from it.

    ``VELOARCH_COMMIT`` wins when set (container images have no ``.git``); "unknown" when neither is available.
    """
    configured = os.environ.get("VELOARCH_COMMIT", "").strip()
    if configured:
        return configured
    root = Path(__file__).resolve().parent.parent
    try:
        head = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel", "--short=12", "HEAD"],
                              capture_output=True, text=True, timeout=5, check=True).stdout.split()
        if len(head) != 2 or Path(head[0]).resolve() != root:
            return "unknown"                       # the package is not a checkout of its own repository
        changes = subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--untracked-files=no",
                                  "--ignore-submodules=dirty"],
                                 capture_output=True, text=True, timeout=10, check=True).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    return head[1] + ("-dirty" if changes else "")
