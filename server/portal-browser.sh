#!/bin/sh
# Starts the browser for portal sign-ins as a user of its own, with a profile that disappears afterwards. The app's
# memory and environment, which lead to the storage key, belong to another user. Only one sign-in runs at a time, so
# whatever is left of the one before is ended first. As this user, that can't reach any other process.
exec /usr/bin/setpriv --reuid=1001 --regid=1001 --clear-groups --inh-caps=-all --ambient-caps=-all --no-new-privs \
  /bin/sh -c '
    kill -9 -1 2>/dev/null
    rm -rf /tmp/portal.*
    profile="$(mktemp -d /tmp/portal.XXXXXX)"
    trap "rm -rf \"$profile\"" EXIT
    HOME="$profile" /usr/bin/chromium-headless-shell "$@" --user-data-dir="$profile"
  ' portal-browser "$@"
