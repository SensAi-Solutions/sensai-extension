#!/usr/bin/env bash
# Builds the extension zip from extension/, copies it to docs/ (served by GitHub Pages) and writes its SHA-256 into the
# guide page (the extension handles a password: the hash lets an IT department check the file).
set -euo pipefail
cd "$(dirname "$0")/.."
V=$(node -e "console.log(require('./extension/manifest.json').version)")
mkdir -p dist
OUT="dist/sensai-registre-$V.zip"
rm -f "$OUT"
(cd extension && zip -qrX "../$OUT" . -x '.*')
SUM=$(shasum -a 256 "$OUT" | cut -d' ' -f1)
cp "$OUT" docs/sensai-registre.zip
node -e "
const fs = require('fs'); const p = 'docs/index.html'
const s = fs.readFileSync(p, 'utf8').replace(/(<span class=\"hash\" id=\"sha256\">)[^<]*(<\/span>)/, '\$1$SUM (version $V)\$2')
fs.writeFileSync(p, s)"
echo "$SUM  $OUT"
