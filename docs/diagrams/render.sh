#!/usr/bin/env sh
# Re-render every Mermaid diagram in this folder to SVG:  sh docs/diagrams/render.sh
# system-overview.svg and resolution.svg are hand-drawn SVG: edit them directly.
# Uses mermaid-cli through npx (the first run downloads it and a headless Chrome).
# To use an installed Chrome instead, set PUPPETEER_CONFIG to a JSON file such as
#   {"executablePath": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
set -e
cd "$(dirname "$0")"
for src in *.mmd; do
  out="${src%.mmd}.svg"
  npx -y @mermaid-js/mermaid-cli@12.2.0 -q -c mermaid.config.json -b white -i "$src" -o "$out" ${PUPPETEER_CONFIG:+-p "$PUPPETEER_CONFIG"}
  # Give the SVG a fixed size (mermaid emits width="100%"), so it displays at its natural size as an <img>.
  node -e '
    const fs = require("fs"), f = process.argv[1];
    let s = fs.readFileSync(f, "utf8");
    const [, , w, h] = s.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
    s = s.replace(/<svg([^>]*?) width="100%"/, `<svg$1 width="${Math.ceil(w)}" height="${Math.ceil(h)}"`);
    fs.writeFileSync(f, s);
  ' "$out"
  echo "rendered $out"
done
