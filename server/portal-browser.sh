#!/bin/sh
# Starts the browser for one portal sign-in as the user that the app picked for it, with a profile that disappears
# afterwards. The app's memory and environment, which lead to the storage key, belong to another user.
exec /usr/bin/setpriv --reuid="$BROWSER_UID" --regid="$BROWSER_UID" \
  --clear-groups --inh-caps=-all --ambient-caps=-all --no-new-privs \
  /bin/sh -c '
    profile="$(mktemp -d)"
    trap "rm -rf \"$profile\"" EXIT
    HOME="$profile" /usr/bin/chromium-headless-shell "$@" --user-data-dir="$profile"
  ' portal-browser "$@"
