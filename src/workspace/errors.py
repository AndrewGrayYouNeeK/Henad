"""Errors the workspace routes turn into HTTP responses."""

from __future__ import annotations


class WorkspaceError(Exception):
    """A request failed with an HTTP status and a client-facing detail."""

    def __init__(self, status: int, detail: str, upstream: str = "") -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail
        # Short, secret-free reason from a service we called (shown only as a header).
        self.upstream = upstream
