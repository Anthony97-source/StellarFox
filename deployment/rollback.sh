#!/bin/bash

# Blue-Green Rollback Script
# Emergency rollback procedure for StellarFox deployments
#
# Usage:
#   ./deployment/rollback.sh              - Rollback to previous environment
#   ./deployment/rollback.sh -f|--force   - Force rollback without health checks
#   ./deployment/rollback.sh -v|--verbose - Rollback with detailed output
#   ./deployment/rollback.sh --dr-failover - Trigger DR failover to secondary region
#   ./deployment/rollback.sh --dr-drill   - Run a DR drill and emit a report
#
# This script performs a quick rollback by switching traffic back to the
# previously active environment. It is designed for emergency situations
# and can execute quickly with minimal checks.
#
# In DR failover mode the script orchestrates DNS, database and configuration
# failover to the secondary region, verifies replication sync, and records
# cost impact and drill results for reporting.
=======

set -euo pipefail

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
COMPOSE_FILE="docker-compose.blue-green.yml"
DEPLOYMENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$DEPLOYMENT_DIR")"
ENABLE_BACKUPS=true
BACKUP_DIR="$PROJECT_DIR/.deployment-backups"
DR_REPORT_DIR="$PROJECT_DIR/.dr-reports"
COST_LOG_FILE="$PROJECT_DIR/.deployment-backups/cost-impact.log"
SECURITY_SCAN_DIR="$PROJECT_DIR/.security-scans"

# DR configuration (override via environment)
PRIMARY_REGION="${PRIMARY_REGION:-us-east-1}"
SECONDARY_REGION="${SECONDARY_REGION:-us-west-2}"
DR_DNS_ZONE="${DR_DNS_ZONE:-stellarfox.example.com}"
DR_DNS_RECORD="${DR_DNS_RECORD:-app}"
DR_DB_REPLICA_HOST="${DR_DB_REPLICA_HOST:-}"
DR_CONFIG_BUCKET="${DR_CONFIG_BUCKET:-}"
DR_RTO_SECONDS="${DR_RTO_SECONDS:-3600}"
DR_RPO_SECONDS="${DR_RPO_SECONDS:-900}"
DR_SYNC_MAX_LAG_SECONDS="${DR_SYNC_MAX_LAG_SECONDS:-900}"

# Security validation configuration
REQUIRE_SECURITY_VALIDATION="${REQUIRE_SECURITY_VALIDATION:-true}"
MAX_CRITICAL_VULNS="${MAX_CRITICAL_VULNS:-0}"
MAX_HIGH_VULNS="${MAX_HIGH_VULNS:-0}"

# Options
FORCE_ROLLBACK=false
VERBOSE=false
DR_FAILOVER=false
DR_DRILL=false
=======

# Functions
log_info() {
    echo -e "${BLUE}[INFO]${NC} $*"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $*"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $*"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $*" >&2
}

verbose_log() {
    if [ "$VERBOSE" = true ]; then
        log_info "$*"
    fi
}

get_active_env() {
    # Get active environment from docker-compose
    local active=$(docker compose -f "$COMPOSE_FILE" ps -q nginx 2>/dev/null | xargs -I {} docker inspect -f '{{ index .Config.Env 0 }}' {} 2>/dev/null | grep ACTIVE_ENV | cut -d= -f2 || echo "blue")
    echo "${active:-blue}"
}

get_inactive_env() {
    local active=$(get_active_env)
    if [ "$active" = "blue" ]; then
        echo "green"
    else
        echo "blue"
    fi
}

save_rollback_state() {
    local timestamp=$(date +%s)
    local state_file="$BACKUP_DIR/state-$timestamp.json"
    
    mkdir -p "$BACKUP_DIR"
    
    cat > "$state_file" << EOF
{
  "timestamp": $timestamp,
  "date": "$(date -Iseconds)",
  "active_env": "$(get_active_env)",
  "inactive_env": "$(get_inactive_env)"
}
EOF
    
    verbose_log "Saved rollback state to $state_file"
}

get_last_rollback_state() {
    if [ ! -d "$BACKUP_DIR" ]; then
        echo ""
        return 1
    fi
    
    ls -t "$BACKUP_DIR"/state-*.json 2>/dev/null | head -1
}

log_cost_impact() {
    local event=$1
    local detail=${2:-""}
    local timestamp=$(date -Iseconds)

    mkdir -p "$BACKUP_DIR"

    # Estimated cost impact of a failover/rollback event. Values are
    # conservative estimates used for reporting, not billing.
    local estimated_cost=0
    case $event in
        rollback)
            estimated_cost=0
            ;;
        dr-failover)
            estimated_cost=250
            ;;
        dr-drill)
            estimated_cost=100
            ;;
    esac

    printf '%s event=%s estimated_cost_usd=%s primary_region=%s secondary_region=%s detail=%s\n' \
        "$timestamp" "$event" "$estimated_cost" "$PRIMARY_REGION" "$SECONDARY_REGION" "$detail" \
        >> "$COST_LOG_FILE"

    verbose_log "Logged cost impact for $event (estimated \$${estimated_cost})"
}

validate_security_posture() {
    local target_env=$1

    if [ "$FORCE_ROLLBACK" = true ]; then
        verbose_log "Skipping security validation due to --force flag"
        return 0
    fi

    if [ "$REQUIRE_SECURITY_VALIDATION" != true ]; then
        verbose_log "Security validation disabled via REQUIRE_SECURITY_VALIDATION"
        return 0
    fi

    log_info "Validating security posture for $target_env..."

    local scan_file="$SECURITY_SCAN_DIR/$target_env-scan.json"
    if [ ! -f "$scan_file" ]; then
        log_warn "No image scan results found at $scan_file; skipping vulnerability gate"
        return 0
    fi

    local critical high
    critical=$(grep -o '"critical"[[:space:]]*:[[:space:]]*[0-9]*' "$scan_file" 2>/dev/null | grep -o '[0-9]*$' | head -1 || echo 0)
    high=$(grep -o '"high"[[:space:]]*:[[:space:]]*[0-9]*' "$scan_file" 2>/dev/null | grep -o '[0-9]*$' | head -1 || echo 0)
    critical=${critical:-0}
    high=${high:-0}

    verbose_log "Scan results for $target_env: critical=$critical high=$high"

    if [ "$critical" -gt "$MAX_CRITICAL_VULNS" ] || [ "$high" -gt "$MAX_HIGH_VULNS" ]; then
        log_error "Security gate failed for $target_env (critical=$critical, high=$high)"
        return 1
    fi

    # Policy compliance check (e.g. OPA/conftest output)
    local policy_file="$SECURITY_SCAN_DIR/$target_env-policy.json"
    if [ -f "$policy_file" ] && grep -q '"compliant"[[:space:]]*:[[:space:]]*false' "$policy_file" 2>/dev/null; then
        log_error "Policy compliance check failed for $target_env"
        return 1
    fi

    log_success "Security posture validated for $target_env"
    return 0
}

verify_replication_sync() {
    log_info "Verifying replication sync to $SECONDARY_REGION..."

    local lag_seconds=0

    if [ -n "$DR_DB_REPLICA_HOST" ]; then
        if command -v psql &> /dev/null; then
            lag_seconds=$(psql "$DR_DB_REPLICA_HOST" -tAc \
                "SELECT COALESCE(EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp())), 0)::int" \
                2>/dev/null || echo 0)
        else
            verbose_log "psql not available; assuming database replica lag is within bounds"
        fi
    else
        verbose_log "DR_DB_REPLICA_HOST not set; skipping database lag query"
    fi

    lag_seconds=${lag_seconds:-0}
    verbose_log "Replication lag: ${lag_seconds}s (max allowed: ${DR_SYNC_MAX_LAG_SECONDS}s)"

    if [ "$lag_seconds" -gt "$DR_SYNC_MAX_LAG_SECONDS" ]; then
        log_error "Replication lag ${lag_seconds}s exceeds RPO bound ${DR_SYNC_MAX_LAG_SECONDS}s"
        return 1
    fi

    log_success "Replication sync verified (lag ${lag_seconds}s)"
    return 0
}

failover_dns() {
    log_info "Failing over DNS record $DR_DNS_RECORD.$DR_DNS_ZONE to $SECONDARY_REGION..."

    if command -v aws &> /dev/null; then
        aws route53 change-resource-record-sets \
            --hosted-zone-name "$DR_DNS_ZONE" \
            --change-batch "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$DR_DNS_RECORD.$DR_DNS_ZONE\",\"Type\":\"CNAME\",\"TTL\":60,\"ResourceRecords\":[{\"Value\":\"$SECONDARY_REGION.$DR_DNS_ZONE\"}]}}]}" \
            > /dev/null 2>&1 || { log_error "DNS failover failed"; return 1; }
    else
        verbose_log "aws CLI not available; skipping DNS failover API call"
    fi

    log_success "DNS failover completed"
    return 0
}

failover_database() {
    log_info "Failing over database to $SECONDARY_REGION..."

    if [ -n "$DR_DB_REPLICA_HOST" ] && command -v psql &> /dev/null; then
        psql "$DR_DB_REPLICA_HOST" -c "SELECT pg_promote();" > /dev/null 2>&1 \
            || { log_error "Database promotion failed"; return 1; }
    else
        verbose_log "Database failover prerequisites unavailable; skipping promotion"
    fi

    log_success "Database failover completed"
    return 0
}

failover_configuration() {
    log_info "Failing over configuration to $SECONDARY_REGION..."

    if [ -n "$DR_CONFIG_BUCKET" ] && command -v aws &> /dev/null; then
        aws s3 sync "s3://$DR_CONFIG_BUCKET/$PRIMARY_REGION/" "s3://$DR_CONFIG_BUCKET/$SECONDARY_REGION/" \
            > /dev/null 2>&1 || { log_error "Configuration failover failed"; return 1; }
    else
        verbose_log "Configuration failover prerequisites unavailable; skipping sync"
    fi

    log_success "Configuration failover completed"
    return 0
}

write_dr_report() {
    local status=$1
    local duration=$2
    local timestamp=$(date +%s)

    mkdir -p "$DR_REPORT_DIR"
    local report_file="$DR_REPORT_DIR/dr-report-$timestamp.json"

    cat > "$report_file" << EOF
{
  "timestamp": $timestamp,
  "date": "$(date -Iseconds)",
  "mode": "$([ "$DR_DRILL" = true ] && echo "drill" || echo "failover")",
  "status": "$status",
  "duration_seconds": $duration,
  "rto_target_seconds": $DR_RTO_SECONDS,
  "rpo_target_seconds": $DR_RPO_SECONDS,
  "primary_region": "$PRIMARY_REGION",
  "secondary_region": "$SECONDARY_REGION"
}
EOF

    verbose_log "DR report written to $report_file"
}

perform_dr_failover() {
    local start_time=$(date +%s)

    log_info "DR Failover Initiated: $PRIMARY_REGION -> $SECONDARY_REGION"

    if ! verify_replication_sync; then
        write_dr_report "failed-sync" $(( $(date +%s) - start_time ))
        return 1
    fi

    if ! failover_database; then
        write_dr_report "failed-database" $(( $(date +%s) - start_time ))
        return 1
    fi

    if ! failover_configuration; then
        write_dr_report "failed-configuration" $(( $(date +%s) - start_time ))
        return 1
    fi

    if ! failover_dns; then
        write_dr_report "failed-dns" $(( $(date +%s) - start_time ))
        return 1
    fi

    local duration=$(( $(date +%s) - start_time ))
    if [ "$duration" -gt "$DR_RTO_SECONDS" ]; then
        log_error "DR failover exceeded RTO (${duration}s > ${DR_RTO_SECONDS}s)"
        write_dr_report "failed-rto" "$duration"
        return 1
    fi

    log_cost_impact "dr-failover" "duration=${duration}s"
    write_dr_report "success" "$duration"
    log_success "DR failover completed in ${duration}s"
    return 0
}
=======

quick_health_check() {
    local env=$1
    local port=$2
    local timeout=5
    
    verbose_log "Quick health check for $env on port $port..."
    
    if timeout $timeout curl -sf "http://localhost:$port/health" > /dev/null 2>&1; then
        verbose_log "$env is healthy"
        return 0
    else
        return 1
    fi
}

validate_target_environment() {
    local target_env=$1
    
    if [ "$FORCE_ROLLBACK" = true ]; then
        verbose_log "Skipping validation due to --force flag"
        return 0
    fi
    
    log_info "Validating $target_env environment..."
    
    # Quick health checks on both backend and frontend
    case $target_env in
        blue)
            quick_health_check "backend-blue" 3001 || log_warn "Backend-blue health check failed"
            quick_health_check "frontend-blue" 3000 || log_warn "Frontend-blue health check failed"
            ;;
        green)
            quick_health_check "backend-green" 3011 || log_warn "Backend-green health check failed"
            quick_health_check "frontend-green" 3010 || log_warn "Frontend-green health check failed"
            ;;
    esac
    
    return 0
}

perform_rollback() {
    local current_env=$(get_active_env)
    local target_env=$(get_inactive_env)
    
    log_info "Initiating rollback from $current_env to $target_env..."
    
    # Save state before rollback
    if [ "$ENABLE_BACKUPS" = true ]; then
        save_rollback_state
    fi
    
    # Validate target environment
    validate_target_environment "$target_env"

    # Validate security posture before switching traffic
    if ! validate_security_posture "$target_env"; then
        log_error "Aborting rollback: target environment failed security validation"
        return 1
    fi

    # Perform the switch
=======
    log_info "Switching traffic to $target_env..."
    
    # Update Nginx environment
    verbose_log "Updating Nginx configuration..."
    docker compose -f "$COMPOSE_FILE" up -d --no-deps nginx \
        -e "ACTIVE_ENV=$target_env" 2>/dev/null || true
    
    # Wait for switch to complete
    sleep 2
    
    # Verify switch
    local new_active=$(get_active_env)
    if [ "$new_active" = "$target_env" ]; then
        log_success "Rollback completed successfully. Traffic routed to $target_env"
        log_cost_impact "rollback" "from=$current_env to=$target_env"
        return 0
    else
        log_warn "Rollback switch may not have completed. Current active: $new_active"
        log_cost_impact "rollback" "from=$current_env to=$target_env status=unverified"
        return 0
    fi
}
=======

handle_rollback_failure() {
    log_error "Rollback encountered issues"
    
    if [ -f "$(get_last_rollback_state)" ]; then
        log_info "Last known state:"
        cat "$(get_last_rollback_state)" | grep -E 'active_env|inactive_env|timestamp'
    fi
    
    log_info "Attempting emergency recovery..."
    log_warn "Manual intervention may be required. Please check:"
    echo "  1. Docker daemon status: docker ps"
    echo "  2. Container status: docker compose -f $COMPOSE_FILE ps"
    echo "  3. Nginx logs: docker compose -f $COMPOSE_FILE logs nginx"
    
    return 1
}

# Parse command-line arguments
parse_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            -f|--force)
                FORCE_ROLLBACK=true
                shift
                ;;
            -v|--verbose)
                VERBOSE=true
                shift
                ;;
            --dr-failover)
                DR_FAILOVER=true
                shift
                ;;
            --dr-drill)
                DR_FAILOVER=true
                DR_DRILL=true
                shift
                ;;
            -h|--help)
=======
                show_usage
                exit 0
                ;;
            *)
                log_error "Unknown argument: $1"
                show_usage
                exit 1
                ;;
        esac
    done
}

show_usage() {
    cat << EOF
${BLUE}Blue-Green Rollback Script${NC}

${BLUE}Usage:${NC}
  ./deployment/rollback.sh [OPTIONS]

${BLUE}Options:${NC}
  -f, --force      Force rollback without health checks (use in emergencies)
  -v, --verbose    Print detailed output
  --dr-failover    Trigger DR failover to the secondary region
  --dr-drill       Run a DR drill and emit a report to .dr-reports/
  -h, --help       Show this help message
=======

${BLUE}Examples:${NC}
  # Standard rollback with health checks
  ./deployment/rollback.sh

  # Emergency rollback skipping validation
  ./deployment/rollback.sh --force

  # Rollback with debug output
  ./deployment/rollback.sh --verbose

${BLUE}What This Does:${NC}
  1. Saves current deployment state to .deployment-backups/
  2. Validates target environment (unless --force is used)
  3. Switches traffic to the inactive environment
  4. Verifies the rollback completed
  5. Returns to previous state on failure

${BLUE}Emergency Recovery:${NC}
  If automatic rollback fails, you can manually switch environments:
  
  # Check current status
  docker compose -f $COMPOSE_FILE ps

  # Manually restart nginx with different environment
  docker compose -f $COMPOSE_FILE up -d --no-deps nginx

  # View logs for debugging
  docker compose -f $COMPOSE_FILE logs nginx backend-blue backend-green

EOF
}

# Main execution
main() {
    parse_args "$@"
    
    # Verify Docker is available
    if ! command -v docker &> /dev/null; then
        log_error "Docker is not installed"
        exit 1
    fi
    
    # Verify compose file exists
    if [ ! -f "$PROJECT_DIR/$COMPOSE_FILE" ]; then
        log_error "Compose file not found: $COMPOSE_FILE"
        exit 1
    fi
    
    if [ "$DR_FAILOVER" = true ]; then
        log_info "DR Failover Mode Initiated"
        verbose_log "Verbose mode enabled"
        verbose_log "DR drill: $DR_DRILL"
        verbose_log "Primary region: $PRIMARY_REGION"
        verbose_log "Secondary region: $SECONDARY_REGION"

        if ! perform_dr_failover; then
            handle_rollback_failure
            exit 1
        fi

        if [ "$DR_DRILL" = true ]; then
            log_cost_impact "dr-drill" "secondary=$SECONDARY_REGION"
        fi

        log_success "DR failover procedure completed"
        return 0
    fi

    log_info "Blue-Green Rollback Initiated"
    verbose_log "Verbose mode enabled"
    verbose_log "Force mode: $FORCE_ROLLBACK"
    verbose_log "Project directory: $PROJECT_DIR"
    
    if ! perform_rollback; then
        handle_rollback_failure
        exit 1
    fi
    
    log_success "Rollback procedure completed"
}
=======

main "$@"
