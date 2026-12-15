"""In-memory jobs for VeloArch's long operations: model analysis and hand-over.

A job is a function run in a thread pool. It reports progress through its :class:`JobContext` and
runs model code only in worker processes (``veloarch.worker``), at most ``max_workers`` at a time
across all jobs and the legacy evaluate endpoint. Cancelling a job stops its worker process.

Jobs live in memory (the last 200 are kept); what they produce is persisted by the job itself
(model records, hand-over packages), so a restart loses the job list, never a result.
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
import time
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from .security import new_error_id

log = logging.getLogger("veloarch.server")

FINAL_STATES = ("done", "failed", "cancelled")
KEEP_JOBS = 200

WorkerRunner = Callable[[dict, float, threading.Event], dict]
"""Runs one worker task: ``runner(task, timeout_s, cancel_event)`` returns the worker's result,
``{"ok": True, "result": {...}}`` or ``{"ok": False, "error": "<plain message>", "kind": ...,
"trace": ...}``; it must stop the worker process soon after ``cancel_event`` is set."""


class JobCancelled(Exception):
    """Raised inside a job function when the job was cancelled."""


class JobFailed(Exception):
    """A failure the user can act on. The message is shown as is: one plain sentence, no traceback.

    ``kind`` is "user" for problems with the input (a file that cannot be loaded) and "internal"
    otherwise (a crash, a timeout); the legacy evaluate endpoint maps them to 400 and 500.
    """

    def __init__(self, message: str, kind: str = "user") -> None:
        super().__init__(message)
        self.kind = kind


def iso_utc(timestamp: Optional[float]) -> Optional[str]:
    if timestamp is None:
        return None
    return dt.datetime.fromtimestamp(timestamp, dt.timezone.utc).isoformat(timespec="seconds").replace(
        "+00:00", "Z")


@dataclass
class Job:
    id: str
    kind: str
    title: str
    status: str = "queued"
    stage: str = "queued"
    message: str = "Waiting for a free worker"
    result: Any = None
    error: Optional[str] = None
    created_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    params: Optional[dict] = None
    cancel_event: threading.Event = field(default_factory=threading.Event, repr=False)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def final(self) -> bool:
        return self.status in FINAL_STATES

    def update(self, **changes: Any) -> None:
        with self._lock:
            for name, value in changes.items():
                setattr(self, name, value)

    def public(self) -> dict:
        """The job as the API returns it."""
        with self._lock:
            start = self.started_at or self.created_at
            end = self.finished_at or time.time()
            return {"id": self.id, "kind": self.kind, "title": self.title, "status": self.status,
                    "progress": {"stage": self.stage, "message": self.message},
                    "result": self.result, "error": self.error, "params": self.params,
                    "created_at": iso_utc(self.created_at), "started_at": iso_utc(self.started_at),
                    "finished_at": iso_utc(self.finished_at), "elapsed_s": round(max(0.0, end - start), 1)}


class JobContext:
    """What a job function receives: progress reporting, cancellation, and worker processes."""

    def __init__(self, job: Job, manager: "JobManager") -> None:
        self._job = job
        self._manager = manager

    @property
    def job_id(self) -> str:
        return self._job.id

    @property
    def cancelled(self) -> bool:
        return self._job.cancel_event.is_set()

    def check_cancelled(self) -> None:
        if self.cancelled:
            raise JobCancelled()

    def progress(self, stage: str, message: str = "", *, cancellable: bool = True) -> None:
        """Report the current stage. While the job is ``cancellable`` this raises JobCancelled if the user
        cancelled it meanwhile; stages that must complete once started pass ``cancellable=False``."""
        if cancellable:
            self.check_cancelled()
        self._job.update(stage=stage, message=message)

    def run_worker(self, task: dict) -> dict:
        """Run ``task`` in a worker process and return its result (JobFailed / JobCancelled otherwise)."""
        result = self._manager.run_worker(task, cancel=self._job.cancel_event)
        self.check_cancelled()
        return result


class JobManager:
    """Runs jobs in a thread pool and keeps the last ``keep`` of them in memory. Thread-safe."""

    def __init__(self, *, runner: WorkerRunner, max_workers: int, timeout: float, keep: int = KEEP_JOBS) -> None:
        self.runner = runner
        self.timeout = float(timeout)
        self.max_workers = max(1, int(max_workers))
        self._slots = threading.BoundedSemaphore(self.max_workers)
        self._pool = ThreadPoolExecutor(max_workers=self.max_workers, thread_name_prefix="veloarch-job")
        self._jobs: "OrderedDict[str, Job]" = OrderedDict()
        self._lock = threading.Lock()
        self._keep = keep

    # ------------------------------------------------------------------------------- jobs
    def submit(self, kind: str, title: str, fn: Callable[[JobContext], Any],
               params: Optional[dict] = None) -> Job:
        """Starts ``fn`` in the pool; ``params`` (optional, JSON) tells clients what the job works on."""
        job = Job(id=uuid.uuid4().hex[:12], kind=kind, title=title, params=params)
        with self._lock:
            self._jobs[job.id] = job
            self._prune()
        self._pool.submit(self._run, job, fn)
        return job

    def get(self, job_id: str) -> Optional[Job]:
        with self._lock:
            return self._jobs.get(job_id)

    def list(self) -> list[Job]:
        """Every job kept, newest first."""
        with self._lock:
            return list(reversed(self._jobs.values()))

    def cancel(self, job_id: str) -> Optional[Job]:
        """Cancel a queued or running job (its worker process is stopped); a finished job is left as is."""
        job = self.get(job_id)
        if job is None or job.final:
            return job
        job.cancel_event.set()
        with job._lock:
            if job.status == "queued":           # never started: final at once
                job.status, job.stage, job.message = "cancelled", "cancelled", "Cancelled before it started"
                job.finished_at = time.time()
            else:
                job.message = "Cancelling…"
        return job

    def shutdown(self) -> None:
        """Cancel every job (stopping the worker processes) and release the threads."""
        for job in self.list():
            if not job.final:
                self.cancel(job.id)
        self._pool.shutdown(wait=False, cancel_futures=True)

    # ---------------------------------------------------------------------------- workers
    def run_worker(self, task: dict, cancel: Optional[threading.Event] = None) -> dict:
        """Run one worker task (waiting for a free worker slot) and return its ``result``.

        Raises JobCancelled when ``cancel`` was set, JobFailed with the worker's plain message otherwise.
        Worker tracebacks are logged under an error id, never passed on.
        """
        cancel = cancel or threading.Event()
        while not self._slots.acquire(timeout=0.2):
            if cancel.is_set():
                raise JobCancelled()
        try:
            if cancel.is_set():
                raise JobCancelled()
            outcome = self.runner(task, self.timeout, cancel)
        finally:
            self._slots.release()
        if cancel.is_set():
            raise JobCancelled()
        if outcome.get("ok"):
            return outcome.get("result") or {}
        message = str(outcome.get("error") or "the worker process failed without a message")
        kind = "user" if outcome.get("kind") == "user" else "internal"
        if kind != "user" and outcome.get("trace"):
            error_id = new_error_id()
            log.error("worker error %s (%s task, %s): %s\n%s", error_id, task.get("task"), outcome.get("kind"),
                      message, outcome["trace"])
            message = f"{message} (error id {error_id}; details in the server log)"
        raise JobFailed(message, kind)

    # ---------------------------------------------------------------------------- internals
    def _run(self, job: Job, fn: Callable[[JobContext], Any]) -> None:
        with job._lock:
            if job.status != "queued":           # cancelled while it waited
                return
            job.status, job.started_at = "running", time.time()
            job.stage, job.message = "starting", "Starting"
        try:
            result = fn(JobContext(job, self))
        except JobCancelled:
            job.update(status="cancelled", stage="cancelled", message="Cancelled", finished_at=time.time())
        except JobFailed as err:
            log.info("%s job %s failed: %s", job.kind, job.id, err)
            job.update(status="failed", stage="failed", message="Failed", error=str(err), finished_at=time.time())
        except Exception:                        # a bug: log it, show only an error id
            error_id = new_error_id()
            log.exception("internal error %s in %s job %s", error_id, job.kind, job.id)
            job.update(status="failed", stage="failed", message="Failed",
                       error=f"internal error (id {error_id}); see the server log", finished_at=time.time())
        else:                                    # the work is persisted: a cancel that came too late changes nothing
            job.update(status="done", stage="done", message="Done", result=result, finished_at=time.time())

    def _prune(self) -> None:
        """Keep at most ``keep`` jobs: drop the oldest finished ones (never a queued or running job)."""
        excess = len(self._jobs) - self._keep
        if excess <= 0:
            return
        for job_id in [j.id for j in self._jobs.values() if j.final][:excess]:
            del self._jobs[job_id]
