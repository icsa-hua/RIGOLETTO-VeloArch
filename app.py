"""Start VeloArch from a checkout: ``python app.py`` is ``veloarch serve --open``.

Arguments, when given, go to the ``veloarch`` command instead (for example ``python app.py serve --port 8000``).
"""
import sys

from veloarch.cli import main

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or ["serve", "--open"]))
