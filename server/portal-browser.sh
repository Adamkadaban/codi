#!/bin/sh
# Starts the browser for portal sign-ins as a user of its own, with a profile that disappears afterwards. The app's
# memory and environment, which lead to the storage key, belong to another user.
exec /usr/bin/setpriv --reuid=1002 --regid=1002 --clear-groups --inh-caps=-all --ambient-caps=-all --no-new-privs \
  /bin/sh -c '
    profile="$(mktemp -d)"
    trap "rm -rf \"$profile\"" EXIT
    HOME="$profile" /usr/bin/chromium-headless-shell "$@" --user-data-dir="$profile"
  ' portal-browser "$@"
