# inside <label>: does this process run under the launchd job <label>?
#   0: yes, the job's pid is this process or one of its parents
#   1: no (the job is not loaded, or it has no running process)
#   2: cannot tell (launchctl print or ps failed, more than one top-level pid line, or the walk did not end in 64 steps)
# Callers treat 2 like 0. XPC_SERVICE_NAME does not answer this: programs that
# a job's shell starts can see 0 there instead of the label. The caller defines
# run (a bounded command), domain (gui/<uid>), and uses bash.
inside() {
    local out prc pids pid p n=0
    out=$(run launchctl print "$domain/$1" 2>&1); prc=$?
    [ "$prc" -eq 113 ] && return 1
    [ "$prc" -eq 0 ] || return 2
    # Only the job's own line: one tab, then "pid = N". Other lines say pid too.
    pids=$(grep -E $'^\tpid = [0-9]+$' <<<"$out")
    case "$pids" in
        '') return 1 ;;
        *$'\n'*) return 2 ;;
    esac
    pid=${pids##*= }
    p=$$
    while [ "$n" -lt 64 ]; do
        [ "$p" = "$pid" ] && return 0
        [ "$p" -le 1 ] && return 1
        p=$(ps -o ppid= -p "$p" 2>/dev/null) || return 2
        p=${p//[[:space:]]/}
        case "$p" in '' | *[!0-9]*) return 2 ;; esac
        n=$((n + 1))
    done
    return 2
}
