#!/bin/bash

# PostgreSQL Replication Verification Script
# Checks that streaming replication is properly configured and functioning

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Configuration
PRIMARY_CONTAINER=${PRIMARY_CONTAINER:-postgres-primary}
STANDBY_CONTAINERS=${STANDBY_CONTAINERS:-"postgres-standby1 postgres-standby2"}
DB_USER=${DB_USER:-bankerchanger}
DB_PASSWORD=${DB_PASSWORD:-bankerchanger}
REPLICATOR_USER=${REPLICATOR_USER:-replicator}

# Functions
log_info() {
    echo -e "${BLUE}[INFO]${NC} $*"
}

log_success() {
    echo -e "${GREEN}[✓]${NC} $*"
}

log_warning() {
    echo -e "${YELLOW}[!]${NC} $*"
}

log_error() {
    echo -e "${RED}[✗]${NC} $*"
}

check_container_running() {
    local container=$1
    if docker ps --format "{{.Names}}" | grep -q "^${container}\$"; then
        log_success "Container $container is running"
        return 0
    else
        log_error "Container $container is NOT running"
        return 1
    fi
}

check_primary_connectivity() {
    log_info "Checking primary database connectivity..."
    if docker exec $PRIMARY_CONTAINER pg_isready -U $DB_USER >/dev/null 2>&1; then
        log_success "Primary database is responding"
        return 0
    else
        log_error "Primary database is NOT responding"
        return 1
    fi
}

check_standby_connectivity() {
    local standby=$1
    log_info "Checking standby $standby connectivity..."
    if docker exec $standby pg_isready -U $REPLICATOR_USER >/dev/null 2>&1; then
        log_success "Standby $standby is responding"
        return 0
    else
        log_error "Standby $standby is NOT responding"
        return 1
    fi
}

check_replication_slots() {
    log_info "Checking replication slots..."
    local result=$(docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -c \
        "SELECT COUNT(*) FROM pg_replication_slots WHERE slot_type = 'physical';" 2>/dev/null)
    
    if [ "$result" -ge 2 ]; then
        log_success "Found $result replication slots (expected >= 2)"
        return 0
    else
        log_error "Found only $result replication slots (expected >= 2)"
        return 1
    fi
}

check_replication_status() {
    log_info "Checking replication status..."
    local result=$(docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -c \
        "SELECT COUNT(*) FROM pg_stat_replication WHERE state = 'streaming';" 2>/dev/null)
    
    if [ "$result" -ge 2 ]; then
        log_success "Found $result streaming replicas (expected >= 2)"
        return 0
    else
        log_error "Found only $result streaming replicas (expected >= 2)"
        return 1
    fi
}

check_replication_lag() {
    log_info "Checking replication lag..."
    
    local output=$(docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -A -c \
        "SELECT client_hostname, 
                EXTRACT(EPOCH FROM replay_lag)::int as lag_seconds,
                pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint as lag_bytes
         FROM pg_stat_replication
         ORDER BY client_hostname;" 2>/dev/null)
    
    if [ -z "$output" ]; then
        log_error "Could not retrieve replication lag"
        return 1
    fi
    
    local all_healthy=true
    while IFS='|' read -r hostname lag_seconds lag_bytes; do
        lag_seconds=${lag_seconds%% *}  # Remove trailing spaces
        
        if [ -z "$hostname" ]; then
            continue
        fi
        
        if [ "$lag_seconds" -lt 1 ]; then
            log_success "Replica $hostname: lag=$lag_seconds seconds (excellent)"
        elif [ "$lag_seconds" -lt 10 ]; then
            log_warning "Replica $hostname: lag=$lag_seconds seconds (acceptable)"
        else
            log_error "Replica $hostname: lag=$lag_seconds seconds (too high)"
            all_healthy=false
        fi
    done <<< "$output"
    
    if [ "$all_healthy" = true ]; then
        return 0
    else
        return 1
    fi
}

check_standby_recovery_mode() {
    local standby=$1
    log_info "Checking if $standby is in recovery mode..."
    
    local result=$(docker exec $standby psql -U $REPLICATOR_USER -t -c \
        "SELECT pg_is_in_recovery();" 2>/dev/null)
    
    if [[ "$result" =~ "t" ]]; then
        log_success "Standby $standby is in recovery mode (correct)"
        return 0
    else
        log_error "Standby $standby is NOT in recovery mode (incorrect)"
        return 1
    fi
}

check_slot_activity() {
    log_info "Checking replication slot activity..."
    
    local output=$(docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -A -c \
        "SELECT slot_name, active FROM pg_replication_slots WHERE slot_type = 'physical';" 2>/dev/null)
    
    if [ -z "$output" ]; then
        log_error "Could not retrieve slot status"
        return 1
    fi
    
    local all_active=true
    while IFS='|' read -r slot_name active; do
        if [ -z "$slot_name" ]; then
            continue
        fi
        
        if [[ "$active" =~ "t" ]]; then
            log_success "Slot $slot_name is active"
        else
            log_error "Slot $slot_name is NOT active"
            all_active=false
        fi
    done <<< "$output"
    
    if [ "$all_active" = true ]; then
        return 0
    else
        return 1
    fi
}

check_synchronous_commit() {
    log_info "Checking synchronous_commit setting..."
    
    local result=$(docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -c \
        "SELECT current_setting('synchronous_commit');" 2>/dev/null)
    
    result=$(echo "$result" | tr -d ' ')
    
    if [ "$result" = "remote_apply" ]; then
        log_success "synchronous_commit is set to 'remote_apply' (excellent for data safety)"
        return 0
    elif [ "$result" = "on" ] || [ "$result" = "remote_write" ]; then
        log_warning "synchronous_commit is set to '$result' (consider using remote_apply)"
        return 0
    else
        log_error "synchronous_commit is set to '$result' (not recommended)"
        return 1
    fi
}

check_wal_level() {
    log_info "Checking wal_level setting..."
    
    local result=$(docker exec $PRIMARY_CONTAINER psql -U $DB_USER -d $DB_USER -t -c \
        "SELECT current_setting('wal_level');" 2>/dev/null)
    
    result=$(echo "$result" | tr -d ' ')
    
    if [ "$result" = "logical" ] || [ "$result" = "replica" ]; then
        log_success "wal_level is set to '$result' (correct)"
        return 0
    else
        log_error "wal_level is set to '$result' (must be 'logical' or 'replica')"
        return 1
    fi
}

# Main execution
main() {
    echo ""
    echo "========================================"
    echo "PostgreSQL Replication Verification"
    echo "========================================"
    echo ""
    
    local failed_checks=0
    
    # Basic connectivity checks
    echo "▼ Container Status"
    check_container_running $PRIMARY_CONTAINER || ((failed_checks++))
    for standby in $STANDBY_CONTAINERS; do
        check_container_running $standby || ((failed_checks++))
    done
    echo ""
    
    # Database connectivity
    echo "▼ Database Connectivity"
    check_primary_connectivity || ((failed_checks++))
    for standby in $STANDBY_CONTAINERS; do
        check_standby_connectivity $standby || ((failed_checks++))
    done
    echo ""
    
    # Configuration checks
    echo "▼ Configuration"
    check_wal_level || ((failed_checks++))
    check_synchronous_commit || ((failed_checks++))
    echo ""
    
    # Replication setup
    echo "▼ Replication Setup"
    check_replication_slots || ((failed_checks++))
    check_slot_activity || ((failed_checks++))
    echo ""
    
    # Replication status
    echo "▼ Replication Status"
    check_replication_status || ((failed_checks++))
    for standby in $STANDBY_CONTAINERS; do
        check_standby_recovery_mode $standby || ((failed_checks++))
    done
    echo ""
    
    # Performance
    echo "▼ Performance"
    check_replication_lag || ((failed_checks++))
    echo ""
    
    # Summary
    echo "========================================"
    if [ $failed_checks -eq 0 ]; then
        log_success "All checks passed! Replication is healthy."
        echo "========================================"
        return 0
    else
        log_error "$failed_checks check(s) failed!"
        echo "========================================"
        return 1
    fi
}

main "$@"
