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
- **Higher state:** if the state rises, for example from `warn` to `alarm`, it sounds at once.
- **Still active afterwards:** the notification is raised again on the server, so it sounds and can be acknowledged again everywhere. For this its state goes to `normal` for a moment, which other plugins may log.

In Skip, use the button with the crossed-out note. The button next to it clears the notification, which starts no quiet time: it sounds again as soon as its source reports it. "Mute Audio" affects only that browser.

Signal K does not allow emergencies to be silenced, only acknowledged. After muting one in Skip the server stays quiet, but browsers may sound again.

## Zones need the sound method

The plugin plays only notifications whose `method` contains `sound`. Zones that you set on a path default to `visual` only. Either add `sound` to the method of the state in the path's metadata, or turn on **Also sound notifications that do not ask for sound** in the plugin settings.

## Installation

Requires Node.js 20 or later. The quiet time was tested with Signal K server 2.38.

```shell
cd ~/.signalk
npm install github:noetskal/signalk-boatswain
```

Restart the server and enable **Boatswain** under Server > Plugin Config.

The plugin needs one of these programs: `aplay` (package `alsa-utils`, present on Raspberry Pi OS), `paplay` (`pulseaudio-utils`) or `play` (`sox`).

### Docker

The official image contains none of these programs, and its user may not use the sound device. Extend the image in your `docker-compose.yml` instead of installing by hand, so that it survives updates. Replace the `image:` line of the service and keep the rest:

```yaml
services:
  signalk-server:
    build:
      dockerfile_inline: |
        FROM cr.signalk.io/signalk/signalk-server:latest
        USER root
        RUN apt-get update && apt-get install -y --no-install-recommends alsa-utils && rm -rf /var/lib/apt/lists/*
        USER node
    devices:
      - /dev/snd
    group_add:
      - "29"  # group id of "audio" on the host, see: getent group audio
```

Then run `docker compose up -d --build`, and `docker compose build --pull` before it to update the server. Install the plugin inside the container:

```shell
docker exec signalk-server npm install --prefix /home/node/.signalk github:noetskal/signalk-boatswain
docker restart signalk-server
```

`docker exec signalk-server aplay -l` lists the sound cards the container can use.

### Troubleshooting

If you hear nothing, look at the plugin's status. When the default device is the wrong one, enter a name from `aplay -L`, such as `plughw:0`, as audio device. The user running the server must be in the `audio` group.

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
