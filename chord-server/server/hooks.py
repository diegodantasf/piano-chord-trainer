"""Generic runtime plugin and hook loader for chord-server.

Plugins live outside the repository by default (e.g. under
``%LOCALAPPDATA%\\piano-chord-server\\plugins``) and can attach custom HTTP
routes, WebSocket message handlers, hook event listeners, and tray menu actions
without coupling domain-specific extensions to the public server code.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import importlib.util
import logging
from pathlib import Path
from types import ModuleType
from typing import Any, Callable, Optional

from fastapi import FastAPI

from server.config import ServerConfig

logger = logging.getLogger("chord_server.hooks")


@dataclass
class HookRegistry:
    """Registry populated by loaded plugins."""

    ws_handlers: dict[str, list[Callable[..., Any]]] = field(default_factory=dict)
    event_handlers: dict[str, list[Callable[..., Any]]] = field(default_factory=dict)
    tray_actions: list[tuple[str, Callable[[], Any]]] = field(default_factory=list)
    plugin_names: list[str] = field(default_factory=list)

    def register_ws_handler(
        self,
        message_type: str,
        handler: Callable[..., Any],
    ) -> None:
        key = str(message_type).strip()
        if not key:
            raise ValueError("message_type must be non-empty")
        self.ws_handlers.setdefault(key, []).append(handler)

    def register_event_handler(
        self,
        event_name: str,
        handler: Callable[..., Any],
    ) -> None:
        key = str(event_name).strip()
        if not key:
            raise ValueError("event_name must be non-empty")
        self.event_handlers.setdefault(key, []).append(handler)

    def register_tray_action(
        self,
        label: str,
        callback: Callable[[], Any],
    ) -> None:
        text = str(label).strip()
        if text:
            self.tray_actions.append((text, callback))


@dataclass
class PluginContext:
    """Context object passed to a plugin's ``register(ctx)`` entrypoint."""

    app: FastAPI
    config: ServerConfig
    registry: HookRegistry

    def on_ws_message(
        self,
        message_type: str,
        handler: Callable[..., Any],
    ) -> None:
        """Register a handler invoked on matching custom WebSocket JSON ``type``."""
        self.registry.register_ws_handler(message_type, handler)

    def on_event(
        self,
        event_name: str,
        handler: Callable[..., Any],
    ) -> None:
        """Register a handler invoked via ``POST /hooks/{event_name}``."""
        self.registry.register_event_handler(event_name, handler)

    def add_tray_action(
        self,
        label: str,
        callback: Callable[[], Any],
    ) -> None:
        """Register an optional tray menu item."""
        self.registry.register_tray_action(label, callback)


def _iter_plugin_files(plugins_dir: Path) -> list[Path]:
    if not plugins_dir or not plugins_dir.is_dir():
        return []
    return sorted(
        p
        for p in plugins_dir.iterdir()
        if p.is_file() and p.suffix == ".py" and not p.name.startswith("_")
    )


def _load_plugin_module(path: Path) -> ModuleType:
    module_name = f"chord_server_plugin_{path.stem}"
    spec = importlib.util.spec_from_file_location(module_name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Could not create import spec for {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_plugins(
    plugins_dir: Path,
    app: FastAPI,
    config: ServerConfig,
    registry: Optional[HookRegistry] = None,
) -> HookRegistry:
    """Discover and register all valid plugins under ``plugins_dir``."""
    reg = registry if registry is not None else HookRegistry()
    ctx = PluginContext(app=app, config=config, registry=reg)

    for path in _iter_plugin_files(Path(plugins_dir)):
        try:
            mod = _load_plugin_module(path)
            register_fn = getattr(mod, "register", None)
            if callable(register_fn):
                register_fn(ctx)
            reg.plugin_names.append(path.stem)
        except Exception as exc:
            logger.warning("Failed to load plugin %s: %s", path.name, exc)

    return reg


def load_tray_actions(plugins_dir: Path) -> list[tuple[str, Callable[[], Any]]]:
    """Load optional tray menu ``(label, callback)`` items from ``plugins_dir``."""
    actions: list[tuple[str, Callable[[], Any]]] = []
    for path in _iter_plugin_files(Path(plugins_dir)):
        try:
            mod = _load_plugin_module(path)
            getter = getattr(mod, "get_tray_actions", None)
            if callable(getter):
                items = getter() or []
                for item in items:
                    if (
                        isinstance(item, tuple)
                        and len(item) == 2
                        and isinstance(item[0], str)
                        and item[0].strip()
                        and callable(item[1])
                    ):
                        actions.append((item[0].strip(), item[1]))
        except Exception as exc:
            logger.warning("Failed to load tray actions from %s: %s", path.name, exc)
    return actions
