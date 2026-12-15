"""The worker process: results, plain errors, timeouts, cancellation and crashes (real child processes)."""
from __future__ import annotations

import os
import subprocess
import sys
import textwrap
import threading
import time
from pathlib import Path

import pytest

from veloarch.samples import find_sample
from veloarch.worker import main, run_task

TIMEOUT = 120.0          # generous: each worker imports torch


def sample_task(sample_id: str, **changes: object) -> dict:
    sample = find_sample(sample_id)
    weights, code = sample.paths()
    task = {"task": "analyze", "weights": str(weights), "code": str(code) if code else None,
            "input_shape": list(sample.input_shape), "allow_code": True}
    task.update(changes)
    return task


def class_file_task(tmp_path: Path, source: str) -> dict:
    """An analysis task whose class file runs ``source`` while it is loaded."""
    code = tmp_path / "model_code.py"
    code.write_text(textwrap.dedent(source), "utf-8")
    weights = tmp_path / "weights.pth"
    weights.write_bytes(b"never read: the class file runs first")
    return {"task": "analyze", "weights": str(weights), "code": str(code), "input_shape": [1, 3, 8, 8],
            "allow_code": True}


def wait_for(predicate, seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return False


def process_gone(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


def test_analysis_in_a_worker(tmp_path: Path):
    outcome = run_task(sample_task("simple_clf"), TIMEOUT, tmp_path)
    assert outcome["ok"], outcome
    result = outcome["result"]
    assert result["operations"] == 1_012_601_856 and result["load_method"] == "class file + weights"
    assert list(tmp_path.iterdir()) == []                  # the task folder is removed


def test_relative_paths_are_the_callers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.chdir(tmp_path)
    task = class_file_task(tmp_path, "raise ValueError('reached the class file')\n")
    task.update(weights="weights.pth", code="model_code.py")
    outcome = run_task(task, TIMEOUT, "work")
    assert outcome["kind"] == "user" and "reached the class file" in outcome["error"]
    assert list((tmp_path / "work").iterdir()) == []


def test_user_errors_come_back_as_plain_messages(tmp_path: Path):
    outcome = run_task(sample_task("simple_clf", code=None), TIMEOUT, tmp_path)
    assert (outcome["ok"], outcome["kind"]) == (False, "user")
    assert "class file" in outcome["error"] and outcome["trace"] == ""
    refused = run_task(sample_task("simple_clf", allow_code=False), TIMEOUT, tmp_path)
    assert refused["kind"] == "user" and "does not run uploaded model code" in refused["error"]
    unknown = run_task({"task": "train"}, TIMEOUT, tmp_path)
    assert unknown["kind"] == "user" and "unknown worker task 'train'" in unknown["error"]


def test_internal_errors_carry_a_trace(tmp_path: Path):
    outcome = run_task({"task": "analyze"}, TIMEOUT, tmp_path)        # no weights: a server bug, not the user's
    assert outcome["kind"] == "internal" and "KeyError" in outcome["error"] and "Traceback" in outcome["trace"]


def test_exit_from_model_code_is_a_user_error(tmp_path: Path):
    outcome = run_task(class_file_task(tmp_path, "def get_model():\n    raise SystemExit(2)\n"), TIMEOUT, tmp_path)
    assert outcome["kind"] == "user" and "called exit()" in outcome["error"]


def test_timeout_stops_the_worker(tmp_path: Path):
    task = class_file_task(tmp_path, "import time\ntime.sleep(600)\n")
    started = time.monotonic()
    outcome = run_task(task, 2.0, tmp_path / "work")
    assert time.monotonic() - started < 6
    assert outcome == {"ok": False, "error": "the analysis took longer than 2 s and was stopped", "kind": "timeout",
                       "trace": ""}
    assert list((tmp_path / "work").iterdir()) == []


def test_cancel_kills_the_whole_process_group(tmp_path: Path):
    pid_file = tmp_path / "grandchild.pid"
    task = class_file_task(tmp_path, f"""
        import subprocess, time
        child = subprocess.Popen(["sleep", "600"])
        open({str(pid_file)!r}, "w").write(str(child.pid))
        time.sleep(600)
    """)
    task["task"] = "handoff"
    cancel = threading.Event()
    outcome: dict = {}
    runner = threading.Thread(target=lambda: outcome.update(run_task(task, TIMEOUT, tmp_path / "work",
                                                                     cancel=cancel)))
    runner.start()
    assert wait_for(lambda: pid_file.exists() and pid_file.read_text(), 60), "the class file did not start"
    cancel.set()
    runner.join(10)
    assert not runner.is_alive()
    assert outcome == {"ok": False, "error": "the hand-over export was cancelled", "kind": "cancelled", "trace": ""}
    assert wait_for(lambda: process_gone(int(pid_file.read_text())), 5), "a process the task started survived"


@pytest.mark.parametrize("source, reason", [
    ("import os\nos._exit(7)\n", "exit code 7"),
    ("import os, signal\nos.kill(os.getpid(), signal.SIGKILL)\n", "killed by SIGKILL, possibly out of memory"),
])
def test_crashes_are_reported(tmp_path: Path, source: str, reason: str):
    print_and_crash = f"print('model code output')\n{source}"
    outcome = run_task(class_file_task(tmp_path, print_and_crash), TIMEOUT, tmp_path / "work")
    assert outcome["kind"] == "crashed"
    assert outcome["error"] == f"the analysis stopped unexpectedly ({reason})"
    assert "model code output" in outcome["trace"]                       # the worker's output, for the log


def test_secrets_stay_out_of_the_worker(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("VELOARCH_AUTH_USER", "admin")
    monkeypatch.setenv("VELOARCH_AUTH_PASSWORD", "secret")
    seen = tmp_path / "seen.txt"
    task = class_file_task(tmp_path, f"""
        import os
        open({str(seen)!r}, "w").write(repr(os.environ.get("VELOARCH_AUTH_PASSWORD")))
    """)
    run_task(task, TIMEOUT, tmp_path / "work")
    assert seen.read_text() == "None"


def test_hand_over_in_a_worker(tmp_path: Path):
    out_dir = tmp_path / "package"
    task = sample_task("simple_det", task="handoff", out_dir=str(out_dir), workload_id="wl_va_det_1x3x320x320",
                       model_name="SimpleDetector", task_type="object_detection", source_file=None, precision=None,
                       rate_per_s=None, deadline_ms=None, use_case=None)
    outcome = run_task(task, TIMEOUT, tmp_path / "work")
    assert outcome["ok"], outcome
    result = outcome["result"]
    assert result["folder"] == str(out_dir) and (out_dir / "model.onnx").is_file()
    handoff = result["handoff"]
    assert handoff["model_id"] == "wl_va_det_1x3x320x320" and handoff["source_file"]["name"] == "simple_det.pth"
    assert handoff["precision"] == {"value": "fp32", "basis": "dtype of the model parameters"}


def test_command_line_usage(tmp_path: Path):
    assert main([]) == 2
    done = subprocess.run([sys.executable, "-m", "veloarch.worker"], capture_output=True, text=True)
    assert done.returncode == 2 and "usage" in done.stderr
