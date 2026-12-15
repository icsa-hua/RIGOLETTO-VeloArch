"""The VeloArch web server: ``create_app(settings)`` builds the single ASGI application (VeloArch's API, the
mounted AIrchitec API and the web UI). Run it with one uvicorn worker: ``veloarch serve``."""
from .app import create_app

__all__ = ["create_app"]
