#!/bin/sh

root=${0%/*}
log_root=${XDG_STATE_HOME:-"$HOME/.local/state"}/claimspan
log=''
if mkdir -p "$log_root"; then
    log=$(mktemp "$log_root/portable-XXXXXX.log")
fi
if [ -z "$log" ]; then
    exec "$root/app/claimspan" "$@"
fi
"$root/app/claimspan" "$@" 2>"$log"
result=$?
if [ "$result" -eq 0 ]; then
    rm -f "$log"
    exit 0
fi

case "$(cat "$log")" in
    *sandbox*|*"Failed to move to new namespace"*|*"Operation not permitted"*)
        message="The operating system refused Chromium’s sandbox. Install the native claimspan package for this system through its package manager." ;;
    *)
        message="claimspan could not start. Install the native package to resolve required system libraries." ;;
esac
message="$message

Diagnostic log: $log"
printf '%s\n' "$message" >&2
if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    if command -v kdialog >/dev/null 2>&1; then kdialog --error "$message" --title claimspan
    elif command -v zenity >/dev/null 2>&1; then zenity --error --text "$message" --title claimspan
    elif command -v xmessage >/dev/null 2>&1; then xmessage "$message"
    fi
fi
exit "$result"
