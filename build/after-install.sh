#!/bin/bash

if type update-alternatives 2>/dev/null >&1; then
    # Remove launcher targets from releases published before the claimspan rename.
    update-alternatives --remove 'research-timeline' '/opt/Research Timeline/research-timeline' || true
    update-alternatives --remove 'research-timeline' '/opt/ResearchTimeline/research-timeline' || true
    update-alternatives --remove 'research-timeline' '/opt/research-timeline/research-timeline' || true

    if [ -L '/usr/bin/research-timeline' -a -e '/usr/bin/research-timeline' -a "`readlink '/usr/bin/research-timeline'`" != '/etc/alternatives/research-timeline' ]; then
        rm -f '/usr/bin/research-timeline'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100 || ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

# Ubuntu can allow user namespaces for root while AppArmor blocks them for
# desktop users. Always configure Electron's privileged fallback sandbox so
# the installed application remains sandboxed in either case.
SANDBOX='/opt/${sanitizedProductName}/chrome-sandbox'
if [ -f "$SANDBOX" ]; then
    chown root:root "$SANDBOX" || exit 1
    chmod 4755 "$SANDBOX" || exit 1
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

if hash gtk-update-icon-cache 2>/dev/null; then
    gtk-update-icon-cache -f -t /usr/share/icons/hicolor || true
fi
