#!/bin/sh
set -eu
umask 077

config=$(mktemp /tmp/kai-redis.XXXXXX)
digest=$(printf '%s' "$REDIS_PASSWORD" | sha256sum)
printf 'appendonly yes\nuser default on #%s ~* &* +@all\n' "${digest%% *}" > "$config"
chown redis "$config"
exec /usr/local/bin/docker-entrypoint.sh redis-server "$config"
