#!/bin/bash
# Launchd starts this once per Aqua login. The apply hook also calls --check,
# which verifies the current policy without sleeping a correctly configured Mac.
set -u
marker="$HOME/.cron/logs/lock-at-login.FAILED"
bounded() { /usr/bin/perl -e 'alarm 3; exec @ARGV or exit 127' -- "$@"; }
fail() {
    printf '%s\n' "$1" >&2
    printf '%s\n' "$1" > "$marker"
    exit 1
}

{{ if eq (includeTemplate ".chezmoitemplates/machine-role" .) "legacy" -}}
domain=/Library/Preferences/com.apple.loginwindow
output=$(bounded /usr/bin/defaults read "$domain" autoLoginUser 2>&1)
rc=$?
# defaults can prefix its diagnostic with a timestamp on a separate line.
missing="The domain/default pair of ($domain, autoLoginUser) does not exist"
missing_key="Error: Could not find key 'autoLoginUser' in domain 'com.apple.loginwindow'."
prefix='^[0-9-]+ [0-9:.]+ defaults\[[0-9]+:[0-9]+\][[:blank:]]*$'
if [[ ${output%%$'\n'*} =~ $prefix ]]; then output=${output#*$'\n'}; fi
if [[ $rc == 1 && ( $output == "$missing" || $output == "$missing_key" ) ]]; then
    rm -f "$marker"
    exit 0
fi
{{ end -}}
[[ -x /usr/bin/pmset ]] || fail 'lock-at-login: pmset is unavailable'
if [[ ${1:-} != --check ]]; then
    /usr/bin/pmset displaysleepnow || fail 'lock-at-login: pmset displaysleepnow failed'
fi

policy=$(bounded /usr/sbin/sysadminctl -screenLock status 2>&1)
rc=$?
if [[ $rc != 0 ]] || ! awk '
    { sub(/^[0-9-]+ [0-9:.]+ sysadminctl\[[0-9]+:[0-9]+\][[:blank:]]+/, "") }
    /^screenLock / {
        if ($0 ~ /^screenLock delay is immediate\.?$/) immediate = 1
        else conflict = 1
    }
    END { exit !(immediate && !conflict) }
' <<<"$policy"; then
    if [[ ${1:-} == --check ]]; then /usr/bin/pmset displaysleepnow; fi
    fail 'lock-at-login: require the password immediately, then check the credential challenge at the console'
fi
# Only a successful login request clears a failed sleep request.
if [[ ${1:-} != --check ]]; then rm -f "$marker"; fi
