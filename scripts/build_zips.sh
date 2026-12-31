#!/bin/bash
# Builds one upload-ready zip per skill in dist/.
set -e; cd "$(dirname "$0")/.."; root=$PWD; rm -rf dist; mkdir dist
for d in plugins/*/skills/*/; do n=$(basename "$d"); (cd "$d/.." && zip -qrX "$root/dist/$n.zip" "$n" -x '*__pycache__*' '*/node_modules/*' '*/dist/*'); echo "dist/$n.zip"; done
