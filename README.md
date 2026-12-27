# mt-bloodpanel

*Your pipeline's test results are in.*

A port of mt-dashboard to [Blood](https://github.com/anomalyco/blood), with a new interface drawn by Blood's own UI library. It shows media-tools runs live, with their history and logs. It only reads: it never changes your media or starts a job.

Written mostly by Claude and reviewed by Bryce as a way to learn more about non-GC languages and how they handle ownership.

## Run it on the server

```sh
docker compose up -d --build
```

Open `http://<server>:8081`. The first build downloads the 130 MB compiler.

## HTTPS, for Tailscale devices only

Optional. A second container, Caddy, serves `https://bloodpanel.campain.me` on the server's Tailscale address. The name is public, but only devices on the tailnet can connect to it. Nothing needs to be opened on the router.

1. In Cloudflare, add an `A` record for `bloodpanel` with the address `tailscale ip -4` prints. Set it to **DNS only**.
2. Create a Cloudflare API token for this one domain with **Zone Read** and **DNS Write**.
3. Add these to `.env`, which stays out of git:

   ```sh
   COMPOSE_PROFILES=https
   TAILSCALE_IP=100.x.x.x
   CF_API_TOKEN=...
   ```
4. Run `docker compose up -d --build`, then `docker compose logs -f caddy` until it says `certificate obtained successfully`. Caddy renews it by itself.

If the page doesn't load, check that Tailscale is on, and that a firewall on the server isn't blocking port 443. With `ufw`, that's `sudo ufw allow in on tailscale0 to any port 443 proto tcp`.

## Where things are

| Path | What it is |
|---|---|
| `runs/` | What a run is, and what we say about it. The server and the screen both use it |
| `runs/report.blood` | The lab report: works out what went wrong, the usual pace and the time left |
| `server/store.blood` | Reads the manifests, the logs and the folder counts |
| `server/main.blood` | The web server and its routes |
| `panel/view.blood` | The screen: state, messages and layout, plus everything drawn except the tubes |
| `panel/rack.blood` | Draws the tubes and their stand |
| `panel/exports.blood` | The functions the browser calls |
| `web/page.js` | Fetches the data, formats times, and shows the lab report, the full log and the retry command |
| `web/icon.svg` | The app icon. `icon/` draws it as PNGs during the build, using Blood's own SVG and image packages |
| `caddy/` | The HTTPS proxy: its image and its settings |
| `web/vendor/` | Blood's browser host from v0.0.23 (MIT), with five small additions marked `BloodPanel:` |
| `fonts/` | An optional heading font of your own, which git ignores. See its README |
| `*_tests.blood` | Tests. Run them with `blood test` |

## The API

| Route | Answer |
|---|---|
| `GET /api/panel` | Every run, boiled down, plus the folder counts. Has an `ETag`; answers 304 when nothing changed |
| `GET /api/report/{run}/{step}` | The lab report on one step, as sentences and numbers |
| `GET /api/log/{run}/{step}?from=N` | Whole log lines from byte `N`, or the end of the log without it. `X-Log-Next` says where to go on. The step can be `pipeline` |
| `GET /api/health` | `ok` |

## Good to know

- **The version is pinned.** Blood is pre-alpha. To move up, change the version and checksum in `Dockerfile`, run `blood pkg lock`, copy `web/vendor` from the same release and put the five additions back.
- **Heights are added up by hand.** The page scrolls the canvas, so `Model.height` in `panel/view.blood` has to match what's drawn. If you change a height, use the constants there, or `rack_height` in `panel/rack.blood` for the tubes.
- **On iPhone and iPad,** open the page in Safari and choose Share, then Add to Home Screen. iOS keeps the icon from that moment, so after changing it, remove the app and add it again.
- **It doesn't use the GPU.** Over HTTPS it could, but with Blood 0.0.23 that's slower here, doesn't finish drawing on an iPhone or iPad, and makes the glass grey. `web/page.js` turns it off in one line, so it's easy to try again with a newer version.
- **There's no login.** Keep it on your home network and your tailnet.
