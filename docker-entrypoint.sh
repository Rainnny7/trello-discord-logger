#!/bin/sh
# Docker creates a missing ./data folder as root, so hand it to the unprivileged user before starting as them.
set -e
if [ "$(id -u)" = "0" ]; then
	chown -R node:node /app/data
	exec su-exec node "$@"
fi
exec "$@"
