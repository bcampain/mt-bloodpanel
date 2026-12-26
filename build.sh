#!/bin/sh
# Builds everything into dist/: the server, the compiled screen and the page.
# Needs Blood 0.0.23, Clang 16+ and wasm-ld.
set -eu
cd "$(dirname "$0")"
# Downloads the exact library versions in package.lock. Quick when they are already here.
blood pkg fetch
mkdir -p dist/web
blood build panel --cdylib --target wasm32-unknown-unknown -o dist/web/surface.wasm
blood build server -o dist/server
cp web/index.html web/page.js web/app.webmanifest web/vendor/*.js web/vendor/ui.wgsl dist/web/
blood run icon -- web/icon.svg dist/web
# The container runs as another account, so everyone must be able to read these.
chmod 644 dist/web/*.png
ls -l dist dist/web
