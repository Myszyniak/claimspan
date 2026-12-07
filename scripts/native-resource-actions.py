#!/usr/bin/env python3
"""Drive the packaged E2E app through AT-SPI only (no CDP or Xvfb)."""

import json
import os
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

PID = int(sys.argv[1])
ARTIFACTS = sys.argv[2]
START = time.monotonic()
LOG = []


def record(action, result=True, details=None):
    item = {
        "elapsedSeconds": round(time.monotonic() - START, 3),
        "action": action,
        "result": bool(result),
    }
    if details is not None:
        item["details"] = details
    LOG.append(item)
    with open(os.path.join(ARTIFACTS, "native-actions.json"), "w", encoding="utf-8") as handle:
        json.dump(LOG, handle, indent=2, ensure_ascii=False)
    print(json.dumps(item, ensure_ascii=False), flush=True)


def wait_until(seconds):
    delay = seconds - (time.monotonic() - START)
    if delay > 0:
        time.sleep(delay)


def app():
    desktop = Atspi.get_desktop(0)
    for index in range(desktop.get_child_count()):
        candidate = desktop.get_child_at_index(index)
        if candidate.get_name() == "claimspan":
            return candidate
    return None


def nodes():
    root = app()
    if root is None:
        return []
    output, stack = [], [root]
    while stack:
        node = stack.pop()
        output.append(node)
        try:
            for index in range(node.get_child_count()):
                try:
                    stack.append(node.get_child_at_index(index))
                except Exception:
                    pass
        except Exception:
            pass
    return output


def find(name, roles=None, contains=False):
    for node in nodes():
        try:
            actual = node.get_name() or ""
            matches = name.lower() in actual.lower() if contains else actual == name
            if matches and (roles is None or node.get_role_name() in roles):
                return node
        except Exception:
            pass
    return None


def activate(name, roles=None, contains=False):
    node = find(name, roles, contains)
    if node is None:
        record(f"activate:{name}", False, "not found")
        return False
    try:
        action = node.get_action_iface()
        if action is None or action.get_n_actions() == 0:
            record(f"activate:{name}", False, "no action")
            return False
        result = action.do_action(0)
        record(f"activate:{name}", result, node.get_role_name())
        time.sleep(0.8)
        return result
    except Exception as error:
        record(f"activate:{name}", False, str(error))
        return False


def key(symbol):
    result = Atspi.generate_keyboard_event(symbol, None, Atspi.KeySynthType.SYM)
    record(f"key:{hex(symbol)}", result)
    time.sleep(0.4)


def type_text(value):
    result = Atspi.generate_keyboard_event(0, value, Atspi.KeySynthType.STRING)
    record("type", result, value)
    time.sleep(1)


def matrix_snapshot():
    names = []
    for node in nodes():
        try:
            name = node.get_name() or ""
            if name and any(token in name.lower() for token in ("matrix", "note", "collapse", "attachment", "region", "connect")):
                names.append({"role": node.get_role_name(), "name": name})
        except Exception:
            pass
    record("matrix-accessibility-snapshot", True, names[:80])


def drag_node(name, dx, dy):
    node = find(name, {"article"})
    if node is None:
        record(f"drag:{name}", False, "not found")
        return
    try:
        extent = node.get_component_iface().get_extents(Atspi.CoordType.SCREEN)
        start = (extent.x + extent.width // 2, extent.y + min(30, extent.height // 2))
        end = (start[0] + dx, start[1] + dy)
        result = Atspi.generate_mouse_event(*start, "b1p")
        time.sleep(0.2)
        result = Atspi.generate_mouse_event(*end, "abs") and result
        time.sleep(0.2)
        result = Atspi.generate_mouse_event(*end, "b1r") and result
        record(f"drag:{name}", result, {"from": start, "to": end})
    except Exception as error:
        record(f"drag:{name}", False, str(error))


deadline = time.monotonic() + 20
while app() is None and time.monotonic() < deadline:
    time.sleep(0.5)
record("packaged-app-visible", app() is not None)
activate("Open E2E Журналистика", {"button"})

# Minute 1 is otherwise idle after the test project has opened.
wait_until(60)
activate("Media Player", {"page tab"})
activate("Play", {"button"})
time.sleep(2)
activate("Skip forward 5 seconds", {"button"})
activate("Skip back 5 seconds", {"button"})
activate("Skip forward 5 seconds", {"button"})
activate("Playback source", {"combo box"})
activate("Proxy", {"menu item"})
activate("Playback source", {"combo box"})
activate("Original", {"menu item"})
activate("Playback source", {"combo box"})
activate("Auto", {"menu item"})
activate("Play", {"button"})

wait_until(120)
activate("Transcript", {"page tab"})
activate("Search", {"button"})
search = find("Search transcript, segment labels, titles, and notes…", {"entry"})
if search is not None:
    try:
        result = search.get_action_iface().do_action(0)
        record("focus:transcript-search", result)
    except Exception as error:
        record("focus:transcript-search", False, str(error))
type_text("evidence")
activate("evidence", {"button"})
key(0xFF56)  # Page_Down
activate("🕓 Key claim Verified 00:00.033 · Research SEG-0001", {"button"})

wait_until(180)
key(0xFF1B)  # Escape search overlay if it is still open.
activate("Evidence Matrix", {"button"})
time.sleep(2)
for candidate in (
    "Open Evidence Matrix E2E Cross-project Matrix",
    "E2E Cross-project Matrix",
):
    if find(candidate, {"button"}) is not None:
        activate(candidate, {"button"})
        break
time.sleep(2)
matrix_snapshot()
for candidate in ("Note", "Add note", "New note"):
    if find(candidate, {"button"}, contains=candidate != "Note") is not None:
        activate(candidate, {"button"}, contains=candidate != "Note")
        break
activate("attachment evidence.pdf", {"article"})
activate("attachment evidence.png", {"article"})
activate("Collapse node", {"button"})
drag_node("note Research note", 90, 45)
first = find("note Research note", {"article"})
second = find("attachment evidence.pdf", {"article"})
if first is not None and second is not None:
    first.get_action_iface().do_action(0)
    Atspi.generate_keyboard_event(0xFFE3, None, Atspi.KeySynthType.PRESS)
    second.get_action_iface().do_action(0)
    Atspi.generate_keyboard_event(0xFFE3, None, Atspi.KeySynthType.RELEASE)
    activate("Connect", {"button"})

wait_until(240)
for candidate in ("Close Evidence Matrix", "Close matrix", "Back"):
    if find(candidate, {"button"}, contains=candidate != "Back") is not None:
        activate(candidate, {"button"}, contains=candidate != "Back")
        break
activate("Media Player", {"page tab"})
activate("Pause", {"button"})

wait_until(285)
record("shutdown-requested", True)
activate("Close project window", {"button"})
activate("File", {"button"})
activate("Quit claimspan Ctrl+Q", {"menu item"})
deadline = time.monotonic() + 5
while os.path.exists(f"/proc/{PID}") and time.monotonic() < deadline:
    time.sleep(0.1)
record("native-process-tree-exited", not os.path.exists(f"/proc/{PID}"))
