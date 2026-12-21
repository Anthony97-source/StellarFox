#!/bin/bash

# PostgreSQL Replication Health Check Script
# Real-time monitoring of replication lag, throughput, and failover readiness

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

# Configuration
PRIMARY_CONTAINER=${PRIMARY_CONTAINER:-postgres-primary}
DB_USER=${DB_USER:-bankerchanger}
DB_PASSWORD=${DB_PASSWORD:-bankerchanger}
REFRESH_INTERVAL=${REFRESH_INTERVAL:-5}

# Functions
log_header() {
    echo -e "${CYAN}=== $* ===${NC}"
}

log_metric() {
    local name=$1
    local value=$2
    local unit=$3
    printf "  %-40s: %s %s\n" "$name" "$value" "$unit"
}

get_replica_status() {
    docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -A -c \
        "SELECT client_hostname || '|' ||
                state || '|' ||
                sync_state || '|' ||
                EXTRACT(EPOCH FROM COALESCE(replay_lag, '0'::interval))::int || '|' ||
                pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint || '|' ||
                EXTRACT(EPOCH FROM COALESCE(write_lag, '0'::interval))::float
         FROM pg_stat_replication
         ORDER BY client_hostname;" 2>/dev/null
}

get_slot_status() {
    docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -A -c \
        "SELECT slot_name || '|' ||
                active || '|' ||
                pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint
         FROM pg_replication_slots;" 2>/dev/null
}

get_wal_info() {
    docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -c \
        "SELECT current_setting('max_wal_size') as max_wal,
                current_setting('wal_keep_size') as keep_wal,
                current_setting('synchronous_commit') as sync_commit;" 2>/dev/null
}

format_bytes() {
    local bytes=$1
    if [ "$bytes" -ge 1073741824 ]; then
        echo "$(( bytes / 1073741824 )) GB"
    elif [ "$bytes" -ge 1048576 ]; then
        echo "$(( bytes / 1048576 )) MB"
    elif [ "$bytes" -ge 1024 ]; then
        echo "$(( bytes / 1024 )) KB"
    else
        echo "$bytes B"
    fi
}

format_lag_color() {
    local seconds=$1
    if [ "$seconds" -lt 1 ]; then
        echo -e "${GREEN}$seconds sec${NC}"
    elif [ "$seconds" -lt 10 ]; then
        echo -e "${YELLOW}$seconds sec${NC}"
    else
        echo -e "${RED}$seconds sec${NC}"
    fi
}

get_failover_readiness() {
    # Check if primary is healthy and has healthy replicas
    docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -c \
        "SELECT CASE
            WHEN COUNT(*) = 0 THEN 'NO_REPLICAS'
            WHEN COUNT(CASE WHEN EXTRACT(EPOCH FROM replay_lag) < 1 THEN 1 END) = COUNT(*) 
              THEN 'EXCELLENT'
            WHEN COUNT(CASE WHEN EXTRACT(EPOCH FROM replay_lag) < 60 THEN 1 END) > 0 
              THEN 'GOOD'
            ELSE 'POOR'
         END as readiness
        FROM pg_stat_replication;" 2>/dev/null
}

# Main display function
display_health() {
    clear
    
    echo ""
    log_header "PostgreSQL Replication Health Monitor"
    echo ""
    
    # Timestamp
    echo -e "${BLUE}$(date '+%Y-%m-%d %H:%M:%S')${NC}"
    echo ""
    
    # Primary status
    log_header "Primary Database Status"
    if docker exec $PRIMARY_CONTAINER pg_isready -U $DB_USER >/dev/null 2>&1; then
        log_metric "Status" "${GREEN}HEALTHY${NC}" ""
    else
        log_metric "Status" "${RED}DOWN${NC}" ""
        return 1
    fi
    echo ""
    
    # Replication configuration
    log_header "Replication Configuration"
    local wal_info=$(get_wal_info)
    local max_wal=$(echo "$wal_info" | grep max_wal | awk '{print $1}' | tr -d '[:space:]')
    local keep_wal=$(echo "$wal_info" | grep keep_wal | awk '{print $1}' | tr -d '[:space:]')
    local sync_commit=$(echo "$wal_info" | grep sync_commit | awk '{print $1}' | tr -d '[:space:]')
    
    log_metric "Max WAL Size" "$max_wal" ""
    log_metric "WAL Keep Size" "$keep_wal" ""
    log_metric "Synchronous Commit" "$sync_commit" ""
    echo ""
    
    # Replication slots
    log_header "Replication Slots"
    get_slot_status | while IFS='|' read -r slot active lag_bytes; do
        if [ -n "$slot" ]; then
            local status=$([ "$active" = "t" ] && echo "${GREEN}ACTIVE${NC}" || echo "${RED}INACTIVE${NC}")
            local lag_fmt=$(format_bytes "$lag_bytes")
            printf "  %-40s: %s (%s)\n" "$slot" "$status" "$lag_fmt"
        fi
    done
    echo ""
    
    # Replica status
    log_header "Connected Replicas"
    local replica_count=0
    local healthy_replicas=0
    
    get_replica_status | while IFS='|' read -r hostname state sync_state lag_seconds lag_bytes write_lag; do
        if [ -n "$hostname" ]; then
            ((replica_count++))
            
            local state_display=$([ "$state" = "streaming" ] && echo "${GREEN}$state${NC}" || echo "${RED}$state${NC}")
            local sync_display=$([ "$sync_state" = "sync" ] && echo "${GREEN}SYNC${NC}" || echo "async")
            local lag_display=$(format_lag_color "$lag_seconds")
            local lag_bytes_display=$(format_bytes "$lag_bytes")
            
            printf "  ${BLUE}%s${NC}\n" "$hostname"
            printf "    State: %s | Sync: %s | Lag: %s (%s)\n" \
                "$state_display" "$sync_display" "$lag_display" "$lag_bytes_display"
            
            if [ "$state" = "streaming" ] && [ "$lag_seconds" -lt 1 ]; then
                ((healthy_replicas++))
            fi
        fi
    done
    echo ""
    
    # Failover readiness
    log_header "Failover Readiness"
    local readiness=$(get_failover_readiness)
    local readiness_color
    case "$readiness" in
        EXCELLENT) readiness_color="${GREEN}${readiness}${NC}" ;;
        GOOD) readiness_color="${YELLOW}${readiness}${NC}" ;;
        *) readiness_color="${RED}${readiness}${NC}" ;;
    esac
    log_metric "Status" "$readiness_color" ""
    log_metric "Healthy Replicas" "$healthy_replicas / $replica_count" ""
    echo ""
    
    # Recommendations
    log_header "Recommendations"
    if [ "$healthy_replicas" -lt 2 ]; then
        echo -e "  ${RED}⚠ WARNING: Less than 2 healthy replicas!${NC}"
        echo "    Failover safety is compromised."
    elif [ "$healthy_replicas" -eq "$replica_count" ] && [ "$readiness" = "EXCELLENT" ]; then
        echo -e "  ${GREEN}✓ All systems optimal. Failover ready.${NC}"
    else
        echo -e "  ${YELLOW}⚠ Monitor replication lag closely.${NC}"
    fi
    echo ""
    
    # Footer
    echo -e "${CYAN}Press Ctrl+C to exit${NC}"
    echo -e "${CYAN}Refreshing in $REFRESH_INTERVAL seconds...${NC}"
    echo ""
}

# Main loop
main() {
    # Run once and exit if requested
    if [ "${1:-}" = "--once" ]; then
        display_health
        exit 0
    fi
    
    # Continuous monitoring
    while true; do
        display_health || break
        sleep $REFRESH_INTERVAL
    done
}

main "$@"
