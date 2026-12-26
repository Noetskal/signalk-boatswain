#!/bin/bash
# Runs in the sound container, see container-player.js for the protocol.
# usage: container.sh <shared directory> <sample rate>
dir=$1
rate=$2
trap 'exit 0' TERM INT

report() {
  printf '%s\n' "$*" >"$dir/status.new" && mv -f "$dir/status.new" "$dir/status"
}

# The packages are kept, so that a new container needs no internet.
install_player() {
  dpkg -i "$dir"/packages/*.deb >/dev/null 2>&1 && return
  apt-get update &&
    apt-get install -y --no-install-recommends -o Dir::Cache::archives=/tmp/packages alsa-utils &&
    rm -rf "$dir/packages" && mkdir "$dir/packages" && cp /tmp/packages/*.deb "$dir/packages/"
}
mkdir -p /tmp/packages/partial
export DEBIAN_FRONTEND=noninteractive
until command -v aplay >/dev/null; do
  report 0 0 installing 'This needs internet once.'
  # In the background, as a signal would otherwise wait for the end of it.
  { install_player || sleep 30; } &
  wait $!
done

pid=
stop_player() {
  [ -n "$pid" ] && kill -9 "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  pid=
}
start_player() {
  local file=$dir/$sound.raw
  if [ "$action" = loop ]; then
    while cat "$file"; do :; done 2>/dev/null
  else
    cat "$file"
  fi | aplay -q -t raw -f S16_LE -r "$rate" -c 1 -D "$device" 2>/tmp/error &
  pid=$!
}

# Reading from a pipe that stays empty waits without starting a process.
exec 3<> <(:)
running=
reported=
retry_at=0
while :; do
  read -rt 0.2 <&3
  read -r number action sound expiry device <"$dir/command" || continue
  printf -v now '%(%s)T' -1

  if [ "$action" = stop ] || [ "$now" -ge "$expiry" ]; then
    stop_player
    running=
    state=ready
  elif [ "$number" != "$running" ]; then
    stop_player
    running=$number
    state=playing
    start_player
  elif [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
    wait "$pid"
    code=$?
    pid=
    if [ "$action" = once ] && [ $code = 0 ]; then
      state=done
    else
      state="failed aplay: $(tail -n 1 /tmp/error)"
      retry_at=$((now + 5))
    fi
  elif [ -z "$pid" ] && [ "$action" = loop ] && [ "$now" -ge "$retry_at" ]; then
    start_player
    retry_at=$((now + 1))
  elif [ -n "$pid" ] && [ "$state" != playing ] && [ "$now" -gt "$retry_at" ]; then
    state=playing
  fi

  if [ "$number $expiry $state" != "$reported" ]; then
    reported="$number $expiry $state"
    report "$reported"
  fi
done
