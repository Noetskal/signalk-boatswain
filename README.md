# Boatswain

A Signal K server plugin that plays notifications as sounds on the server itself, through whatever speaker is connected to it. No browser has to be open.

| State | Sound |
| --- | --- |
| `alert` | once |
| `warn`, `alarm`, `emergency` | continuous, until the notification clears or somebody silences or acknowledges it |

If several notifications are active, the one with the highest state is heard. The sounds are those of [Skip](https://github.com/halos-org/skip).

## Silencing and acknowledging

Silence or acknowledge a notification in Freeboard-SK, in Skip, or through the [Notifications API](https://demo.signalk.org/documentation/Developing/REST_APIs/Notifications_API.html). The sound stops and the path stays quiet for the quiet time, 10 minutes by default. You can set a different quiet time for each path.

- **Hovering values:** the path stays quiet even if the notification clears and comes back during the quiet time.
- **Cleared in an app:** apps like KIP, Skip and AvNav can also clear a notification, which sets it to `normal` although its source has not. That starts the quiet time as well. If the source itself reports `normal`, the problem is over and there is no quiet time.
- **Higher state:** if the state rises, for example from `warn` to `alarm`, it sounds at once.
- **Still active afterwards:** the notification is raised again on the server, so it sounds and can be acknowledged again everywhere. For this its state goes to `normal` for a moment, which other plugins may log.

In Skip and KIP, the button with the crossed-out note silences a notification, and the one next to it clears it. "Mute Audio" affects only that browser.

AvNav goes by the state alone. It sounds a notification again as soon as its source repeats it, also during the quiet time, and does not notice when it is silenced or acknowledged elsewhere. The server stays quiet.

Signal K does not allow emergencies to be silenced, only acknowledged. After muting one in Skip the server stays quiet, but browsers may sound again.

## Muting for a time

The webapp has these buttons:

- **Mute**, at each sounding notification, silences that one for its quiet time, for all apps. An emergency is silenced only on the server. **Unmute** ends it early.
- **Acknowledge all** acknowledges everything that is active now, for all apps. New notifications sound as usual. It asks for how long: the usual quiet times, or up to 8 hours.
- **Mute all** silences everything for up to 8 hours, for all apps, including what is raised while it lasts. The notifications stay visible. When the time is over, or after **Unmute**, what is still active sounds again. Restarting the plugin, which saving in Plugin Config also does, ends it.

**Mute all also silences emergencies on the server**, unless you turn on **New emergencies sound despite Mute all**. Other apps may go on sounding an emergency until it is acknowledged, because Signal K does not let it be silenced.

## Turning a path off

Each path can be set to one of these. Use `*` at the end for everything below it, such as `environment.depth.*`.

- **Show and play sound:** the default.
- **Show without sound:** the server stays quiet, Freeboard-SK and Skip still show the notification.
- **Turn off:** the notification is neither played nor shown in Freeboard-SK, Skip or other clients. The server reports it as `normal`, whatever its state, **emergencies included**. Other plugins do not see it either. It still appears in Boatswain's history, marked as turned off. When you turn the path back on or stop the plugin, a notification that is still active returns.

## Webapp and Freeboard-SK

Open **Boatswain** under Webapps. It shows the active notifications, a history of the last 500, and all settings behind the gear. Turned off paths are listed only in the history; the setting "Hide turned off notifications" changes that. Server > Plugin Config offers the same settings. If security is on, changing anything needs a login with write access.

In Freeboard-SK, a button with a boatswain's pipe opens the same view, either in a side panel or, with the setting "Open as", in a window on the map that can be moved and resized. Reload Freeboard-SK after changing that. Closing only hides the view: it stays loaded and up to date. The button takes the colour of the highest active notification: blue for `alert`, yellow for `warn`, orange for `alarm`, red for `emergency`. Muted and acknowledged ones count, turned off ones do not. This needs a Freeboard-SK version with plotter extensions (tested with 3.6.1).

Freeboard-SK shows notifications for `environment.depth` only if the depth alarm is enabled in its own settings.

## Zones need the sound method

The plugin plays only notifications whose `method` contains `sound`. Zones that you set on a path default to `visual` only. Either add `sound` to the method of the state in the path's metadata, or turn on **Also sound notifications that do not ask for sound** in the plugin settings.

## Installation

Requires Node.js 20 or later. Tested with Signal K server 2.38.

npm 12 and later refuse to install from GitHub without `--allow-git=all`, and stop with `EALLOWGIT`.

### Signal K in a container (Universal Installer, Podman, Docker)

```shell
podman exec signalk-server npm install --allow-git=all --prefix /home/node/.signalk github:noetskal/signalk-boatswain
```

Restart Signal K and enable **Boatswain** under Server > Plugin Config. With Docker, use `docker exec`.

The Signal K container has no access to the sound card. The plugin therefore plays through a small container of its own, `sk-signalk-boatswain`, which it runs with the Container Manager plugin ([signalk-container](https://github.com/dirkwa/signalk-container) 1.24 or later). The [Universal Installer](https://github.com/dirkwa/signalk-universal-installer) already includes that plugin. Elsewhere, install it from the App Store; it needs the Podman or Docker socket in the Signal K container.

- The sound container needs internet once, to set itself up. The downloaded packages are kept, so it can be created again offline.
- With rootless Podman, your user on the host must be in the `audio` group. The Universal Installer takes care of that.
- If Signal K crashes, a continuous sound ends after 10 seconds.

### Signal K without a container

```shell
cd ~/.signalk
npm install --allow-git=all github:noetskal/signalk-boatswain
```

Restart Signal K and enable **Boatswain** under Server > Plugin Config.

The plugin needs one of these programs: `aplay` (package `alsa-utils`, present on Raspberry Pi OS), `paplay` (`pulseaudio-utils`) or `play` (`sox`). The user running the server must be in the `audio` group.

### When the speaker fails

The plugin checks the audio device with a moment of silence: when a device is plugged in or out, every ten minutes, and every five seconds while it does not work.

- **Unplugged:** after about ten seconds, `notifications.signalk-boatswain.sound` is raised as `warn`, so that other apps show it and sound for it. After a start this takes up to two minutes, as the sound container may still be setting itself up.
- **Plugged in again:** the notification clears by itself, and a notification that is still active sounds again. The device is remembered by its name, so the USB port does not matter.
- **Not noticed:** a speaker or wireless headset that is switched off while its USB part stays connected, or turned down.

To do without the warning, for example on a boat without a speaker, turn off the path `signalk-boatswain.sound`.

### Troubleshooting

If you hear nothing, look at the plugin's status. When the default device is the wrong one, which is common on a Raspberry Pi whose HDMI has no screen, choose another under Settings > Audio output in the webapp. "Other…" takes any name from `aplay -L`. For the sound container, `podman exec sk-signalk-boatswain aplay -L` lists the names, and `podman logs sk-signalk-boatswain` shows how its setup went.

To try it out, raise a notification and clear it with the returned id (add a token if security is on):

```shell
curl -X POST http://localhost:3000/signalk/v2/api/notifications \
  -H 'Content-Type: application/json' \
  -d '{"state": "warn", "message": "Test", "path": "boatswain.test"}'
curl -X DELETE http://localhost:3000/signalk/v2/api/notifications/<id>
```

## Development

`npm test` runs the tests. They need no sound device.

## License

MIT. For the sounds see [sounds/CREDITS.txt](sounds/CREDITS.txt).
