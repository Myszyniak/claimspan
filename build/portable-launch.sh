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

case "$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"')" in
    arch|cachyos) native='pacman package (.pkg.tar.zst)' ;;
    fedora|opensuse*) native='RPM package (.rpm)' ;;
    ubuntu|debian|linuxmint) native='Debian package (.deb)' ;;
    *) native='native package for your Linux distribution' ;;
esac
if grep -qiE 'sandbox|failed to move to new namespace|operation not permitted' "$log"; then
    reason="The operating system refused Chromium’s sandbox."
elif missing=$(grep -m1 -F 'error while loading shared libraries:' "$log"); then
    reason="Missing shared library: ${missing#*error while loading shared libraries: }"
else
    reason="claimspan could not load a required component."
fi
message="$reason Install the $native from the same claimspan build.

Diagnostic log: $log"
printf '%s\n' "$message" >&2
if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    if command -v kdialog >/dev/null 2>&1; then kdialog --error "$message" --title claimspan
    elif command -v zenity >/dev/null 2>&1; then zenity --error --text "$message" --title claimspan
    elif "$root/claimspan" --show-launch-error "$message"; then :
    elif command -v xmessage >/dev/null 2>&1; then xmessage "$message"
    fi
fi
exit "$result"
