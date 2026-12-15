"""Browser test of the whole app (opt-in): VELOARCH_E2E=1 python -m pytest -q tests/test_e2e.py

It starts a real VeloArch server in a subprocess (a free port, a temporary data folder, the exploration engine's
quick profile AIRCHITEC_DSE_PROFILE=test) and drives the UI in Chromium with Playwright:

* the happy path of a study: a sample model from the Studies page → step 1 analysis → step 2 hardware → step 3 use
  case (attach) → step 4 exploration → step 5 results → step 6 report (steps 3 to 5 only when the exploration
  engine is installed);
* every route of the route table in veloarch/web/assets/js/app.js, with real ids from the data the happy path made.

Any console error or warning, uncaught page error, failed request or HTTP error response fails the test.
Needs: pip install -r requirements-dev.txt && python -m playwright install chromium.
Screenshots of a failure are written next to the temporary data folder (the path is in the failure message).
"""
from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from contextlib import closing
from pathlib import Path
from typing import Any, Iterator, Optional
from urllib.parse import quote

import pytest

REPO = Path(__file__).resolve().parents[1]
APP_JS = REPO / "veloarch" / "web" / "assets" / "js" / "app.js"

pytestmark = pytest.mark.skipif(os.environ.get("VELOARCH_E2E") != "1",
                                reason="browser test: set VELOARCH_E2E=1 to run it")

STEP_TIMEOUT_MS = 60_000           # one UI step (analysis of a sample, attach)
EXPLORE_TIMEOUT_MS = 300_000       # one exploration with the quick profile
ROUTE_SETTLE_S = 25.0              # how long a route may show loading indicators before the test moves on
PAGE_ERRORS = ("This page could not be loaded", "This page failed to display", "Page not found")


# ------------------------------------------------------------------------------------------------ the server
def free_port() -> int:
    with closing(socket.socket(socket.AF_INET, socket.SOCK_STREAM)) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Server:
    def __init__(self, data_dir: Path, log_path: Path) -> None:
        self.port = free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        self.log_path = log_path
        env = {k: v for k, v in os.environ.items() if not k.startswith("VELOARCH_")}
        env.update({"AIRCHITEC_DSE_PROFILE": "test", "PYTHONUNBUFFERED": "1"})
        self.log = open(log_path, "wb")
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "veloarch.cli", "serve", "--host", "127.0.0.1", "--port", str(self.port),
             "--data-dir", str(data_dir)],
            cwd=REPO, env=env, stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True)

    def wait_ready(self, timeout: float = 90.0) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"the server exited with {self.proc.returncode}; log: {self.log_path}")
            try:
                with urllib.request.urlopen(self.base + "/api/health", timeout=2) as r:
                    if r.status == 200:
                        return
            except (OSError, urllib.error.URLError):
                time.sleep(0.3)
        raise RuntimeError(f"the server did not answer within {timeout:.0f} s; log: {self.log_path}")

    def api(self, method: str, path: str, body: Any = None) -> Any:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"X-VeloArch": "1", "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=10)
        self.log.close()


@pytest.fixture(scope="module")
def server(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Server]:
    root = tmp_path_factory.mktemp("veloarch-e2e")
    srv = Server(root / "data", root / "server.log")
    try:
        srv.wait_ready()
        yield srv
    finally:
        srv.stop()


@pytest.fixture(scope="module")
def browser() -> Iterator[Any]:
    sync_api = pytest.importorskip("playwright.sync_api", reason="pip install playwright")
    with sync_api.sync_playwright() as p:
        try:
            b = p.chromium.launch()
        except Exception as err:                 # the browser binary is missing
            pytest.skip(f"Chromium is not installed for Playwright (python -m playwright install chromium): {err}")
        yield b
        b.close()


class Watch:
    """Collects everything that must not happen in the browser."""

    def __init__(self, page: Any) -> None:
        self.problems: list[str] = []
        self.where = "start"
        page.on("console", self._console)
        page.on("pageerror", lambda exc: self.problems.append(f"[{self.where}] uncaught error: {exc}"))
        page.on("requestfailed", self._failed)
        page.on("response", self._response)

    def _console(self, msg: Any) -> None:
        if msg.type in ("error", "warning"):
            self.problems.append(f"[{self.where}] console {msg.type}: {msg.text}")

    def _failed(self, request: Any) -> None:
        failure = request.failure or ""
        if "ERR_ABORTED" in failure:             # a request the page dropped when it navigated away
            return
        self.problems.append(f"[{self.where}] request failed: {request.method} {request.url} ({failure})")

    def _response(self, response: Any) -> None:
        if response.status >= 400:
            self.problems.append(f"[{self.where}] HTTP {response.status}: {response.request.method} {response.url}")


@pytest.fixture
def page(browser: Any, server: Server, tmp_path: Path) -> Iterator[Any]:
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    pg = context.new_page()
    pg.set_default_timeout(STEP_TIMEOUT_MS)
    pg.watch = Watch(pg)
    pg.shots = tmp_path
    yield pg
    context.close()


def fail_with_screenshot(page: Any, message: str) -> None:
    path = page.shots / f"failure-{int(time.time())}.png"
    try:
        page.screenshot(path=str(path), full_page=True)
    except Exception:                            # the page may be gone
        path = None
    pytest.fail(f"{message}" + (f" (screenshot: {path})" if path else ""))


def assert_clean(page: Any) -> None:
    problems = page.watch.problems
    if problems:
        fail_with_screenshot(page, "the browser reported problems:\n" + "\n".join(problems[:40]))


# ------------------------------------------------------------------------------------------------ helpers
def settle(page: Any, timeout: float = ROUTE_SETTLE_S) -> None:
    """Wait until the page shows no loading indicator (or until the timeout: long computations may go on)."""
    deadline = time.monotonic() + timeout
    quiet_since: Optional[float] = None
    while time.monotonic() < deadline:
        busy = page.locator("main .loading-block, main .reloading-indicator, .boot").count()
        if busy == 0:
            quiet_since = quiet_since or time.monotonic()
            if time.monotonic() - quiet_since > 0.6:
                return
        else:
            quiet_since = None
        page.wait_for_timeout(150)


def check_no_error_panel(page: Any, where: str) -> None:
    text = page.locator("main").inner_text()
    for marker in PAGE_ERRORS:
        if marker in text:
            fail_with_screenshot(page, f"{where}: the page shows “{marker}”")


def study_of(server: Server, study_id: str) -> dict:
    return server.api("GET", f"/api/studies/{quote(study_id)}")


def wait_until(predicate: Any, timeout_ms: int, what: str, page: Any) -> Any:
    deadline = time.monotonic() + timeout_ms / 1000
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        page.wait_for_timeout(500)
    fail_with_screenshot(page, f"timed out waiting for {what}")


def click_continue(page: Any, step_label: str) -> None:
    button = page.get_by_role("link", name=re.compile(rf"^Continue to {step_label}", re.I)).or_(
        page.get_by_role("button", name=re.compile(rf"^Continue to {step_label}", re.I)))
    button.first.click()


def route_patterns() -> list[str]:
    """The `path` patterns of the ROUTES table in app.js (first arguments of its helper calls, or `path:` keys)."""
    source = APP_JS.read_text("utf-8")
    start = source.index("export const ROUTES")
    end = source.index("\n];", start)
    table = source[start:end]
    patterns = re.findall(r"""(?:path:\s*|\(\s*)["'](/[A-Za-z0-9_/:*.-]*)["']""", table)
    assert len(patterns) >= 20, f"could not read the route table of {APP_JS} (found {len(patterns)} routes)"
    return list(dict.fromkeys(patterns))


def concrete_path(pattern: str, ids: dict) -> Optional[str]:
    """A real address for a route pattern, or None when no value is known for one of its parameters."""
    parts = [p for p in pattern.split("/") if p]
    out: list[str] = []
    for i, part in enumerate(parts):
        if part[0] not in ":*":
            out.append(part)
            continue
        name, prev = part[1:], (parts[i - 1] if i else "")
        if prev == "study" and name == "id":
            value = ids.get("study")
        elif prev == "models" and name == "id":
            value = ids.get("model")
        elif prev in ("usecases", "explorations") and name == "uc":
            value = ids.get("uc")
        elif prev == ":uc" and name == "tab":
            value = "profile"
        elif name == "view":
            value = "recommendation"
        elif prev == "across" and name in ("tab", "rest"):
            value = "overview"
        elif prev == "workloads" and name == "id":
            value = ids.get("workload")
        elif prev == "cards" and name == "id":
            value = ids.get("card")
        elif prev == "guide" and name == "section":
            value = "analysis"
        elif name == "rest":
            value = {"usecases": f"{ids.get('uc')}/profile" if ids.get("uc") else None,
                     "results": ids.get("uc"), "data": "cards"}.get(prev, "x")
        else:
            value = None
        if not value:
            return None
        out.append("/".join(quote(v, safe="") for v in str(value).split("/")))
    return "/" + "/".join(out)


# ------------------------------------------------------------------------------------------------ the test
def test_study_happy_path_and_every_route(page: Any, server: Server) -> None:
    info = server.api("GET", "/api/info")
    engine = bool(info["airchitec"]["available"])
    watch = page.watch

    # Studies page: first run, start a study from a sample
    watch.where = "home"
    page.goto(server.base + "/#/")
    settle(page)
    check_no_error_panel(page, "home")
    page.get_by_role("radio", name="Try a sample").or_(page.get_by_role("button", name="Try a sample")).first.click()
    page.get_by_role("button", name=re.compile(r"^Analyse ResNet-18$")).click()
    page.wait_for_url(re.compile(r"#/study/[^/]+/model"), timeout=STEP_TIMEOUT_MS)
    study_id = re.search(r"#/study/([^/?]+)/", page.url).group(1)

    # 1 Model: the analysis finishes and shows its numbers
    watch.where = "step 1 model"
    wait_until(lambda: study_of(server, study_id)["steps"]["model"] == "done", STEP_TIMEOUT_MS,
               "the model analysis", page)
    settle(page)
    page.locator("main .chart").first.wait_for()          # operations by layer type
    page.locator("main summary", has_text="Layers").first.click()   # the layer table sits in a closed section
    page.locator("main table").first.wait_for()           # the layer table
    check_no_error_panel(page, "step 1")

    # 2 Hardware: the roofline is computed for the study's hardware
    click_continue(page, "hardware")
    page.wait_for_url(re.compile(r"#/study/[^/]+/hardware"))
    watch.where = "step 2 hardware"
    settle(page)
    page.locator("main .chart").first.wait_for()
    check_no_error_panel(page, "step 2")

    if engine:
        # 3 Use case: pick one with an AI workload to replace, take its suggested rate, attach the model
        click_continue(page, "use case")
        page.wait_for_url(re.compile(r"#/study/[^/]+/usecase"))
        watch.where = "step 3 use case"
        settle(page)
        ucs = server.api("GET", f"/airchitec/api/ucs?scenario={quote(study_id)}")
        chosen = None
        for uc in ucs:
            preview = server.api("GET", f"/api/studies/{quote(study_id)}/usecase-preview?uc={quote(uc['id'])}")
            if preview["would_replace"] and preview["suggested"]["rate"]:
                chosen = uc
                break
        assert chosen, "no use case with an AI workload to replace"
        page.locator("main").get_by_text(chosen["name"], exact=True).first.click()
        settle(page)
        rate = page.get_by_label("Rate", exact=True)
        if rate.count() and not rate.first.input_value():
            rate.first.fill(str(preview["suggested"]["rate"]))
        page.get_by_role("button", name=re.compile(r"^Attach model$")).click()
        wait_until(lambda: study_of(server, study_id)["attach"]["status"] in ("done", "failed"), STEP_TIMEOUT_MS * 2,
                   "the model to be attached", page)
        attach = study_of(server, study_id)["attach"]
        assert attach["status"] == "done", f"attaching failed: {attach.get('error')}"
        page.locator("main .ucs-done").wait_for()                 # "Attached"
        page.locator("main summary", has_text="Attach details").first.click()
        page.get_by_role("link", name="Download package").or_(
            page.get_by_role("button", name="Download package")).first.wait_for()
        check_no_error_panel(page, "step 3")

        # 4 Exploration: quick run without the sensitivity analysis; the app moves on to the results
        click_continue(page, "exploration")
        page.wait_for_url(re.compile(r"#/study/[^/]+/explore"))
        watch.where = "step 4 exploration"
        settle(page)
        page.locator("main summary", has_text="Advanced").first.click()     # samples sit under Advanced
        samples = page.get_by_label(re.compile(r"^Sensitivity samples"))
        if samples.count():
            samples.first.fill("0")
        page.get_by_role("button", name="Run exploration").click()
        page.wait_for_url(re.compile(r"#/study/[^/]+/results"), timeout=EXPLORE_TIMEOUT_MS)
        study = study_of(server, study_id)
        assert study["exploration"]["status"] == "done", study["exploration"]

        # 5 Results: the recommendation, the alternatives and the details render
        watch.where = "step 5 results"
        settle(page)
        check_no_error_panel(page, "step 5")
        for view in ("alternatives", "details", "recommendation"):
            page.goto(f"{server.base}/#/study/{quote(study_id)}/results/{view}")
            watch.where = f"step 5 results/{view}"
            settle(page)
            check_no_error_panel(page, f"results/{view}")

    # 6 Report
    page.goto(f"{server.base}/#/study/{quote(study_id)}/report")
    watch.where = "step 6 report"
    settle(page)
    check_no_error_panel(page, "step 6")
    page.get_by_role("button", name="Save as PDF").first.wait_for()
    page.get_by_role("button", name="Download Markdown").first.wait_for()
    assert_clean(page)

    # every route of the route table, with real ids
    study = study_of(server, study_id)
    ids = {"study": study_id, "model": study["model_id"], "uc": study.get("use_case")}
    if engine:
        workloads = server.api("GET", "/airchitec/api/workloads?scenario=base")
        cards = server.api("GET", "/airchitec/api/cards?scenario=base")
        ids["workload"] = (workloads[0] if isinstance(workloads, list) and workloads else {}).get("id")
        ids["card"] = (cards[0] if isinstance(cards, list) and cards else {}).get("id")
    visited, skipped = [], []
    for pattern in route_patterns():
        path = concrete_path(pattern, ids)
        if path is None:
            skipped.append(pattern)
            continue
        watch.where = f"route {path}"
        page.goto(f"{server.base}/#{path}")
        settle(page)
        check_no_error_panel(page, path)
        visited.append(path)
    print(f"\nengine {'installed' if engine else 'not installed'}; visited {len(visited)} routes; skipped {skipped}")
    assert len(visited) >= 20, f"only {len(visited)} routes visited; skipped {skipped}"
    assert_clean(page)
