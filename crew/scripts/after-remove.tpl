#!/bin/bash
# Runs after the .deb is removed. Taken from electron-builder 25.1.8 (MIT), with the AppArmor part added.

# Delete the link to the binary
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/usr/bin/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

profile='/etc/apparmor.d/${executable}'
if [ -f "$profile" ]; then
    apparmor_parser --remove "$profile" >/dev/null 2>&1 || true
    rm -f "$profile"
fi
