#!/usr/bin/env python3
"""
Report the issues ``manage.py validate`` finds in unit files.

A long running worker: it reads one JSON request per line on stdin and
writes one JSON response per line on stdout. A request is::

    {"providers": [<manage.py>, ...],   # every provider of the workspace
     "documents": {<path>: <text>},     # unsaved editor contents
     "validate": [<path>, ...],         # files to report issues for
     "reload": bool}                    # files changed on disk

and the response is ``{"issues": {<path>: [issue, ...]}}`` (or
``{"error": <traceback>}``) with, for each issue,
``line_start``, ``line_end`` (1-based), ``severity`` (error, warning or
advice), ``kind``, ``message`` and ``field`` (or null).

Units are checked like ``manage.py validate --strict --deprecated`` does,
with every provider of the workspace loaded, so references to units of
other providers resolve. Needs checkbox-ng (plainbox) to be importable.
"""

import json
import logging
import os
import re
import sys
import traceback

from plainbox.impl.providers import special
from plainbox.impl.providers.embedded_providers import (
    ManagePyProvider1PlugIn,
)
from plainbox.impl.secure.plugins import now
from plainbox.impl.secure.providers.v1 import Provider1
from plainbox.impl.unit.validators import UnitValidationContext


def load_provider(manage_py):
    # Built-in plainbox providers only call setup() under __main__
    provider_dir = os.path.dirname(os.path.abspath(manage_py))
    parent = os.path.dirname(provider_dir)
    get_def = getattr(
        special, "get_{}_def".format(os.path.basename(provider_dir)), None
    )
    if get_def and parent.endswith(
        os.path.join("plainbox", "impl", "providers")
    ):
        definition = get_def()
        definition.location = provider_dir
        return Provider1.from_definition(definition, secure=False, check=False)
    with open(manage_py, encoding="UTF-8") as stream:
        text = stream.read()
    plugin = ManagePyProvider1PlugIn(
        manage_py, text, now(), validate=False, check=False
    )
    return plugin.plugin_object


def origin_file(unit_or_issue):
    origin = getattr(unit_or_issue, "origin", None)
    filename = getattr(getattr(origin, "source", None), "filename", None)
    return os.path.abspath(filename) if filename else None


def cause(exc):
    return exc.__cause__ or exc.__context__


def problem_file(exc):
    """The file a loading problem (PlugInError) is about."""
    filename = getattr(cause(exc), "filename", None)
    if not filename:
        match = re.match(r"Cannot load (?:.* from )?'(.*?)': ", str(exc))
        filename = match and match.group(1)
    return os.path.abspath(filename) if filename else None


class Workspace:
    def __init__(self):
        self.manage_pys = None
        self.providers = []
        # path -> text loaded instead of the file on disk
        self.overrides = {}

    def load(self, manage_pys):
        self.manage_pys = list(manage_pys)
        self.providers = []
        self.overrides = {}
        for manage_py in self.manage_pys:
            try:
                provider = load_provider(manage_py)
                provider.unit_list  # Load now
            except Exception as exc:  # noqa: BLE001 - skip broken provider
                logging.warning("Cannot load %s: %s", manage_py, exc)
                continue
            self.providers.append(provider)
        names = {p.name for p in self.providers}
        for builtin in (special.get_categories(), special.get_manifest()):
            if builtin.name not in names:
                self.providers.append(builtin)

    def provider_of(self, path):
        for provider in self.providers:
            if path.startswith(provider.base_dir + os.sep):
                return provider
        return None

    def set_text(self, path, text):
        """Load the units of `path` from `text` (None: from disk)."""
        provider = self.provider_of(path)
        if provider is None:
            return
        loader = provider._loader
        loader.unit_list = [
            u for u in loader.unit_list if origin_file(u) != path
        ]
        loader.problem_list = [
            p for p in loader.problem_list if problem_file(p) != path
        ]
        for units in (loader.id_map, loader.path_map):
            for key in list(units):
                units[key] = [u for u in units[key] if origin_file(u) != path]
                if not units[key]:
                    del units[key]
        if text is None:
            try:
                with open(path, encoding="UTF-8") as stream:
                    text = stream.read()
            except OSError:
                return
        loader._load_file(path, text, provider._load_kwargs)

    def apply(self, documents):
        for path in list(self.overrides):
            if path not in documents:
                del self.overrides[path]
                self.set_text(path, None)
        for path, text in documents.items():
            if self.overrides.get(path) != text:
                self.overrides[path] = text
                self.set_text(path, text)

    def validate(self, paths):
        context = UnitValidationContext(self.providers)
        result = {path: [] for path in paths}
        for provider in self.providers:
            for exc in provider.problem_list:
                path = problem_file(exc)
                if path in result:
                    result[path].append(early_issue(exc))
            for unit in provider.unit_list:
                if origin_file(unit) not in result:
                    continue
                for issue in unit.check(context=context, live=True):
                    path = origin_file(issue) or origin_file(unit)
                    if path in result:
                        result[path].append(to_json(issue))
        return result


def early_issue(exc):
    """A file that plainbox cannot load (no unit of it is used)."""
    error = cause(exc) or exc
    line = getattr(error, "lineno", None)
    mark = getattr(error, "problem_mark", None)  # YAML
    if mark is not None:
        line = mark.line + 1
    message = str(getattr(error, "msg", None) or error)
    return {
        "line_start": line or 1,
        "line_end": line or 1,
        "severity": "error",
        "kind": "syntax_error",
        "message": message,
        "field": None,
    }


def to_json(issue):
    origin = issue.origin
    start = getattr(origin, "line_start", None) or 1
    end = getattr(origin, "line_end", None) or start
    return {
        "line_start": start,
        "line_end": end,
        "severity": str(issue.severity),
        "kind": str(issue.kind),
        "message": issue.message,
        "field": str(getattr(issue, "field", None) or "") or None,
    }


def main():
    # Keep stdout for responses
    logging.basicConfig(stream=sys.stderr, level=logging.ERROR)
    workspace = Workspace()
    for line in sys.stdin:
        try:
            response = {"issues": handle(workspace, json.loads(line))}
        except Exception:  # noqa: BLE001 - report, keep serving
            workspace.manage_pys = None  # Start afresh next time
            response = {"error": traceback.format_exc()}
        sys.stdout.write(json.dumps(response) + "\n")
        sys.stdout.flush()


def handle(workspace, request):
    providers = request.get("providers", [])
    if request.get("reload") or providers != workspace.manage_pys:
        workspace.load(providers)
    documents = {
        os.path.abspath(p): t for p, t in request.get("documents", {}).items()
    }
    workspace.apply(documents)
    paths = [os.path.abspath(p) for p in request.get("validate", [])]
    return workspace.validate(paths)


if __name__ == "__main__":
    main()
