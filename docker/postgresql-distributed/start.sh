

#!/bin/bash
set -euo pipefail

case "$PG_NODE" in
    pg1) own=$PG_NODE1_HOST peer=$PG_NODE2_HOST ;;
    pg2) own=$PG_NODE2_HOST peer=$PG_NODE1_HOST ;;
    *) echo 'Expected pg1 or pg2' >&2; exit 1 ;;
esac
[[ $PG_DOCKER_NAT_CIDR =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/32$ || -z $PG_DOCKER_NAT_CIDR ]]

# Generate a per-host HBA even when the data directory came from another PC.
hba=$(mktemp /tmp/ventas-pg-hba.XXXXXX)
ident=$(mktemp /tmp/ventas-pg-ident.XXXXXX)
printf 'labadmin postgres pgadmin\n' > "$ident"
cat > "$hba" <<EOF
local all pgadmin peer map=labadmin
local all all scram-sha-256
host ventas_operaciones ventas_app,pgcheck 192.168.3.101/32 scram-sha-256
host ventas_operaciones ventas_monitor $own/32 scram-sha-256
host postgres pgadmin $peer/32 scram-sha-256
host replication pgrepl $peer/32 scram-sha-256
EOF
if [[ -n $PG_DOCKER_NAT_CIDR ]]; then
    cat >> "$hba" <<EOF
host ventas_operaciones ventas_app,pgcheck,ventas_monitor $PG_DOCKER_NAT_CIDR scram-sha-256
host postgres pgadmin $PG_DOCKER_NAT_CIDR scram-sha-256
host replication pgrepl $PG_DOCKER_NAT_CIDR scram-sha-256
EOF
fi
chown postgres:postgres "$hba" "$ident"
chmod 0600 "$hba" "$ident"
export PG_HBA_OVERRIDE=$hba PG_IDENT_OVERRIDE=$ident
exec bash /lab/node.sh "$@"
