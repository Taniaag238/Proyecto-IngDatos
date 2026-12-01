#!/bin/bash
set -euo pipefail
install -o mongodb -g mongodb -m 0400 /secrets/key /tmp/mongo-key
kind=$1
port=$2
if [[ $kind == router ]]; then
    exec gosu mongodb mongos --bind_ip_all --port "$port" --keyFile /tmp/mongo-key \
        --configdb "configLab/$MONGO_CONFIG_HOSTS"
fi

case "$kind" in
    configLab) role=(--configsvr) ;;
    shardA|shardB) role=(--shardsvr) ;;
    replicaLab) role=() ;;
    *) exit 2 ;;
esac
exec docker-entrypoint.sh mongod --bind_ip_all --port "$port" --keyFile /tmp/mongo-key \
    --replSet "$kind" "${role[@]}" --wiredTigerCacheSizeGB "$MONGO_WT_CACHE_GB" \
    --oplogSize 128 --setParameter maxIndexBuildMemoryUsageMegabytes=64
