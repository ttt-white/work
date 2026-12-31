# Run once per user-approved session. No command, path or setting comes from
# the socket. Its EOF also releases the change when Work crashes or is killed.
zmodload zsh/net/socket || exit 1
zsocket "$1" || exit 1
socketfd=$REPLY
setopt pipefail

changed=0
sleep_disabled() {
  # macOS can omit SleepDisabled until it is set for the first time.
  /usr/bin/pmset -g | /usr/bin/awk '
    /^Currently in use:/ { valid=1 }
    $1 == "SleepDisabled" { found=1; value=$2 }
    END { if (found) print value; else if (valid) print 0; else exit 1 }'
}
verify_sleep_disabled() {
  # A failed pmset can still print a partial listing. Check its exit status
  # before comparing the value, especially the fallback 0 for a missing key.
  local observed
  observed=$(sleep_disabled) && [[ $observed == "$1" ]]
}
restore() {
  if (( changed )); then
    /usr/bin/pmset -a disablesleep 0 && verify_sleep_disabled 0 || return 1
    changed=0
  fi
}
trap 'restore' EXIT
trap 'exit 1' HUP INT TERM PIPE

while read -r -k 1 -u "$socketfd" request; do
  case $request in
    1)
      previous=$(sleep_disabled) || exit 1
      case $previous in
        0)
          changed=1
          /usr/bin/pmset -a disablesleep 1 && verify_sleep_disabled 1 || exit 1
          ;;
        1) ;; # Already disabled by the user or another app. Leave it alone.
        *) exit 1 ;;
      esac
      ;;
    0) restore || exit 1 ;;
    *) exit 1 ;;
  esac
  print -rn -u "$socketfd" -- "$request" || exit 1
done
