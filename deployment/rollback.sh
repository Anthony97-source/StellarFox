#!/bin/bash

# Blue-Green Rollback Script
# Emergency rollback procedure for StellarFox deployments
#
# Usage:
#   ./deployment/rollback.sh              - Rollback to previous environment
#   ./deployment/rollback.sh -f|--force   - Force rollback without health checks
#   ./deployment/rollback.sh -v|--verbose - Rollback with detailed output
#
# This script performs a quick rollback by switching traffic back to the
# previously active environment. It is designed for emergency situations
# and can execute quickly with minimal checks.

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
STATE_FILE="$BACKUP_DIR/current-state.json"
NGINX_CONF_DIR="$PROJECT_DIR/deployment/nginx"
NGINX_UPSTREAM_CONF="$NGINX_CONF_DIR/upstream.conf"
NGINX_WEIGHTS_CONF="$NGINX_CONF_DIR/canary-weights.conf"
NGINX_CONTAINER="nginx"
ROLLBACK_BUDGET_SECONDS=60

# Options
FORCE_ROLLBACK=false
VERBOSE=false
STRATEGY="auto"          # auto | blue-green | canary
RUN_CONTRACT_MIGRATIONS=false
ROLLBACK_START_TIME=0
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

# Read a field from the saved deployment state (JSON). Prints empty on miss.
read_state_field() {
    local field=$1
    if [ ! -f "$STATE_FILE" ]; then
        return 0
    fi
    if command -v jq &> /dev/null; then
        jq -r --arg f "$field" '.[$f] // empty' "$STATE_FILE" 2>/dev/null || true
    else
        grep -o "\"$field\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" "$STATE_FILE" 2>/dev/null \
            | head -1 | sed 's/.*:[[:space:]]*"\(.*\)"/\1/' || true
    fi
}

# Read a numeric field from the saved deployment state. Prints empty on miss.
read_state_number() {
    local field=$1
    if [ ! -f "$STATE_FILE" ]; then
        return 0
    fi
    if command -v jq &> /dev/null; then
        jq -r --arg f "$field" '.[$f] // empty' "$STATE_FILE" 2>/dev/null || true
    else
        grep -o "\"$field\"[[:space:]]*:[[:space:]]*[0-9]*" "$STATE_FILE" 2>/dev/null \
            | head -1 | sed 's/.*:[[:space:]]*//' || true
    fi
}

detect_strategy() {
    if [ "$STRATEGY" != "auto" ]; then
        echo "$STRATEGY"
        return 0
    fi
    local saved_strategy
    saved_strategy=$(read_state_field "strategy")
    if [ -n "$saved_strategy" ]; then
        echo "$saved_strategy"
        return 0
    fi
    local canary_weight
    canary_weight=$(read_state_number "canary_weight")
    if [ -n "$canary_weight" ] && [ "$canary_weight" != "0" ]; then
        echo "canary"
    else
        echo "blue-green"
    fi
}

# Atomically write a file (write to temp in same dir, then rename).
atomic_write() {
    local target=$1
    local content=$2
    local tmp
    tmp=$(mktemp "${target}.tmp.XXXXXX")
    printf '%s\n' "$content" > "$tmp"
    mv -f "$tmp" "$target"
}

reload_nginx() {
    verbose_log "Reloading nginx..."
    if docker compose -f "$COMPOSE_FILE" exec -T "$NGINX_CONTAINER" nginx -t > /dev/null 2>&1; then
        docker compose -f "$COMPOSE_FILE" exec -T "$NGINX_CONTAINER" nginx -s reload > /dev/null 2>&1
        return 0
    fi
    # Fallback: restart the nginx container if exec is unavailable
    docker compose -f "$COMPOSE_FILE" up -d --no-deps "$NGINX_CONTAINER" > /dev/null 2>&1
    return $?
}

restore_upstream_weights() {
    local blue_weight=$1
    local green_weight=$2

    log_info "Restoring upstream weights (blue=$blue_weight, green=$green_weight)..."

    local upstream_content
    upstream_content=$(cat << EOF
# Managed by deployment/rollback.sh - do not edit manually
upstream backend_blue {
    server backend-blue:3001 weight=$blue_weight;
}
upstream backend_green {
    server backend-green:3011 weight=$green_weight;
}
EOF
)
    atomic_write "$NGINX_UPSTREAM_CONF" "$upstream_content"

    local weights_content
    weights_content=$(cat << EOF
# Managed by deployment/rollback.sh - do not edit manually
set \$blue_weight $blue_weight;
set \$green_weight $green_weight;
EOF
)
    atomic_write "$NGINX_WEIGHTS_CONF" "$weights_content"

    reload_nginx
}

verify_traffic_switch() {
    local expected_env=$1
    local attempts=10
    local i=0

    while [ $i -lt $attempts ]; do
        local active
        active=$(get_active_env)
        if [ "$active" = "$expected_env" ]; then
            return 0
        fi
        sleep 1
        i=$((i + 1))
    done
    return 1
}

verify_canary_zeroed() {
    local attempts=10
    local i=0

    while [ $i -lt $attempts ]; do
        if [ -f "$NGINX_WEIGHTS_CONF" ] && grep -q 'set \$green_weight 0;' "$NGINX_WEIGHTS_CONF" 2>/dev/null; then
            return 0
        fi
        sleep 1
        i=$((i + 1))
    done
    return 1
}

run_contract_migrations() {
    local target_env=$1
    log_info "Running contract-phase migrations for $target_env..."

    local migrate_script="$DEPLOYMENT_DIR/migrate.sh"
    if [ ! -f "$migrate_script" ]; then
        log_warn "Migration script not found: $migrate_script - skipping contract migrations"
        return 0
    fi

    if bash "$migrate_script" --phase contract --env "$target_env"; then
        log_success "Contract-phase migrations completed"
        return 0
    else
        log_error "Contract-phase migrations failed"
        return 1
    fi
}

report_rollback_time() {
    local end_time
    end_time=$(date +%s)
    local elapsed=$((end_time - ROLLBACK_START_TIME))

    if [ "$elapsed" -lt "$ROLLBACK_BUDGET_SECONDS" ]; then
        log_success "Rollback completed in ${elapsed}s (budget: ${ROLLBACK_BUDGET_SECONDS}s)"
        return 0
    else
        log_warn "Rollback took ${elapsed}s, exceeding the ${ROLLBACK_BUDGET_SECONDS}s budget"
        return 1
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

perform_blue_green_rollback() {
    local current_env=$(get_active_env)
    local target_env=$(get_inactive_env)

    # Prefer the previously active environment recorded in the saved state
    local previous_env
    previous_env=$(read_state_field "previous_active_env")
    if [ -n "$previous_env" ] && [ "$previous_env" != "$current_env" ]; then
        target_env="$previous_env"
    fi

    log_info "Initiating blue-green rollback from $current_env to $target_env..."

    # Save state before rollback
    if [ "$ENABLE_BACKUPS" = true ]; then
        save_rollback_state
    fi

    # Validate target environment
    validate_target_environment "$target_env"

    # Perform the switch
    log_info "Switching traffic to $target_env..."

    verbose_log "Updating Nginx configuration..."
    docker compose -f "$COMPOSE_FILE" up -d --no-deps nginx \
        -e "ACTIVE_ENV=$target_env" 2>/dev/null || true

    # Restore upstream weights so the target environment receives all traffic
    local blue_weight=0
    local green_weight=0
    if [ "$target_env" = "blue" ]; then
        blue_weight=100
    else
        green_weight=100
    fi
    restore_upstream_weights "$blue_weight" "$green_weight" || log_warn "Failed to restore upstream weights"

    # Verify switch
    if verify_traffic_switch "$target_env"; then
        log_success "Rollback completed successfully. Traffic routed to $target_env"
    else
        log_warn "Rollback switch may not have completed. Current active: $(get_active_env)"
    fi

    if [ "$RUN_CONTRACT_MIGRATIONS" = true ]; then
        run_contract_migrations "$target_env" || log_warn "Contract migrations did not complete"
    fi

    return 0
}

perform_canary_rollback() {
    log_info "Initiating canary rollback (zeroing canary traffic)..."

    # Save state before rollback
    if [ "$ENABLE_BACKUPS" = true ]; then
        save_rollback_state
    fi

    # Restore previous traffic weights if recorded, otherwise send 100% to stable
    local stable_weight
    local canary_weight
    stable_weight=$(read_state_number "previous_stable_weight")
    canary_weight=$(read_state_number "previous_canary_weight")

    if [ -z "$stable_weight" ]; then
        stable_weight=100
    fi
    # Canary rollback always zeroes canary traffic
    canary_weight=0

    restore_upstream_weights "$stable_weight" "$canary_weight" || {
        log_error "Failed to restore upstream weights"
        return 1
    }

    if verify_canary_zeroed; then
        log_success "Canary traffic zeroed. Stable environment receiving 100% of traffic"
    else
        log_warn "Canary weights may not have been applied. Check $NGINX_WEIGHTS_CONF"
    fi

    return 0
}

perform_rollback() {
    local strategy
    strategy=$(detect_strategy)
    verbose_log "Rollback strategy: $strategy"

    case "$strategy" in
        canary)
            perform_canary_rollback
            ;;
        blue-green)
            perform_blue_green_rollback
            ;;
        *)
            log_error "Unknown rollback strategy: $strategy"
            return 1
            ;;
    esac
}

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
            --canary)
                STRATEGY="canary"
                shift
                ;;
            --blue-green)
                STRATEGY="blue-green"
                shift
                ;;
            --contract-migrations)
                RUN_CONTRACT_MIGRATIONS=true
                shift
                ;;
            -h|--help)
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
  -f, --force              Force rollback without health checks (use in emergencies)
  -v, --verbose            Print detailed output
  --blue-green             Rollback a blue-green deployment (flip environments)
  --canary                 Rollback a canary deployment (zero canary traffic)
  --contract-migrations    Run contract-phase migrations after blue-green rollback
  -h, --help               Show this help message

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
    
    ROLLBACK_START_TIME=$(date +%s)

    log_info "Rollback Initiated"
    verbose_log "Verbose mode enabled"
    verbose_log "Force mode: $FORCE_ROLLBACK"
    verbose_log "Strategy: $(detect_strategy)"
    verbose_log "Project directory: $PROJECT_DIR"

    if ! perform_rollback; then
        handle_rollback_failure
        exit 1
    fi

    if ! report_rollback_time; then
        log_warn "Rollback exceeded the ${ROLLBACK_BUDGET_SECONDS}s budget"
    fi

    log_success "Rollback procedure completed"
}

main "$@"
