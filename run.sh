#!/bin/bash
set -e
cd "$(dirname "$0")"
node --max-old-space-size=6000 app.js