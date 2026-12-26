# mt-bloodpanel

*Your pipeline's test results are in.*

A port of mt-dashboard to [Blood](https://github.com/anomalyco/blood), with a new interface drawn by Blood's own UI library.

**This is a smoke test.** It shows one screen with sample data and doesn't read your pipeline yet.

## Run it on the server

```sh
docker compose up -d --build
```

Open `http://<server>:8081`. The first build downloads the 130 MB compiler.

## Where things are

| Path | What it is |
|---|---|
| `panel/view.blood` | The screen: state, messages and drawing |
| `panel/exports.blood` | The functions the browser calls |
| `server/main.blood` | The web server |
| `web/index.html` | The page around the canvas, and the log, which is ordinary HTML |
| `web/vendor/` | Blood's browser host, copied unchanged from v0.0.23 (MIT) |
| `*_tests.blood` | Tests. Run them with `blood test` |

## Good to know

- **The version is pinned.** Blood is pre-alpha. To move up, change the version and checksum in `Dockerfile`, run `blood pkg lock`, and copy `web/vendor` from the same release.
- **Heights live in two places.** `web/index.html` sets how tall the canvas is, and `panel/view.blood` fills it. Change them together.
- **There's no login.** Keep it on your home network.
