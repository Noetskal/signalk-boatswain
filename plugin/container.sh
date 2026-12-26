#!/bin/bash
# Runs in the sound container, see container-player.js for the protocol.
# usage: container.sh <shared directory> <sample rate>
dir=$1
rate=$2
export LC_ALL=C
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
  fi | aplay "${format[@]}" -D "$device" 2>/tmp/error &
  pid=$!
}
ended() {
  [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null
}

# Plays a moment of silence to see whether the device works: when a device was
# plugged in or out, when the last attempt failed, and else every ten minutes.
check_device() {
  local nodes=(/dev/snd/*)
  if [ "${nodes[*]}" != "$known_nodes" ] || [ "$device" != "$known_device" ]; then
    stop_player
    [ "$device" = "$known_device" ] || health=checking
    known_nodes="${nodes[*]}"
    known_device=$device
    check_at=0
    aplay -l >"$dir/devices.new" 2>/dev/null
    mv -f "$dir/devices.new" "$dir/devices"
  fi
  if ended; then
    if wait "$pid"; then
      health=ready
      check_at=$((now + 600))
    else
      health="failed $(tail -n 1 /tmp/error)"
      check_at=$((now + 5))
    fi
    pid=
  elif [ -z "$pid" ] && [ "$now" -ge "$check_at" ]; then
    aplay "${format[@]}" -D "$device" <"$dir/silence.raw" 2>/tmp/error &
    pid=$!
  fi
}

# Reading from a pipe that stays empty waits without starting a process.
exec 3<> <(:)
format=(-q -t raw -f S16_LE -r "$rate" -c 1)
health=checking
check_at=0
known_nodes=
known_device=
running=
finished=
reported=
retry_at=0
while :; do
  read -rt 0.2 <&3
  read -r number action sound expiry device <"$dir/command" || continue
  printf -v now '%(%s)T' -1

  if [ "$action" = stop ] || [ "$now" -ge "$expiry" ] || [ "$number" = "$finished" ]; then
    [ -n "$running" ] && stop_player
    running=
    check_device
    state=$health
  elif [ "$number" != "$running" ]; then
    stop_player
    running=$number
    state=playing
    start_player
  elif ended; then
    wait "$pid"
    code=$?
    pid=
    if [ "$action" = once ] && [ $code = 0 ]; then
      health=ready
    else
      health="failed $(tail -n 1 /tmp/error)"
      retry_at=$((now + 5))
      check_at=$retry_at
    fi
    state=$health
    [ "$action" = once ] && finished=$number
  elif [ -z "$pid" ] && [ "$now" -ge "$retry_at" ]; then
    start_player
    retry_at=$((now + 1))
  elif [ -n "$pid" ] && [ "$state" != playing ] && [ "$now" -gt "$retry_at" ]; then
    state=playing
    health=ready
  fi

  if [ "$number $expiry $state" != "$reported" ]; then
    reported="$number $expiry $state"
    report "$reported"
  fi
done
