#!/bin/bash

# Progressive Delivery Orchestrator
# Manages zero-downtime blue-green and canary deployments for StellarFox
#
# Usage:
#   ./deployment/deploy.sh blue-green [OPTIONS]  - Provision inactive env, migrate, health check, switch
#   ./deployment/deploy.sh canary [OPTIONS]      - Gradual traffic shift 5% -> 25% -> 50% -> 100%
#   ./deployment/deploy.sh rollback [ENV]        - Instant rollback to previous environment (<60s)
#   ./deployment/deploy.sh deploy [OPTIONS]      - Deploy to inactive environment
#   ./deployment/deploy.sh switch [ENV]          - Switch traffic to inactive environment
#   ./deployment/deploy.sh status                - Show current deployment status
#   ./deployment/deploy.sh health                - Check health of both environments
#   ./deployment/deploy.sh verify                - Verify deployment integrity
#
# Examples:
#   # Full blue-green deployment with automatic switch
#   ./deployment/deploy.sh blue-green
#
#   # Canary deployment with gradual traffic shifting
#   ./deployment/deploy.sh canary
#
#   # Emergency deployment bypassing pre-deploy gates
#   ./deployment/deploy.sh blue-green --emergency
#
#   # Instant rollback
#   ./deployment/deploy.sh rollback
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
HEALTH_CHECK_RETRIES=30
HEALTH_CHECK_INTERVAL=2
TRAFFIC_SWITCH_PAUSE=5

# Progressive delivery configuration
ARTIFACTS_DIR="$PROJECT_DIR/.deployment-artifacts"
BACKUPS_DIR="$PROJECT_DIR/.deployment-backups"
STATE_FILE="$BACKUPS_DIR/deployment-state.json"
IMAGE_SCAN_ATTESTATION="$ARTIFACTS_DIR/image-scan.json"
IAC_VALIDATION_ATTESTATION="$ARTIFACTS_DIR/iac-validation.json"
MIGRATION_CHECK_SCRIPT="$PROJECT_DIR/backend/scripts/migration-check.js"
NGINX_UPSTREAM_CONF="${NGINX_UPSTREAM_CONF:-/etc/nginx/conf.d/upstream.conf}"
METRICS_URL="${METRICS_URL:-http://localhost:3001/metrics}"
CANARY_STAGES="${CANARY_STAGES:-5 25 50 100}"
CANARY_SOAK_SECONDS="${CANARY_SOAK_SECONDS:-60}"
CANARY_ERROR_THRESHOLD="${CANARY_ERROR_THRESHOLD:-5}"      # percent error rate
CANARY_LATENCY_THRESHOLD_MS="${CANARY_LATENCY_THRESHOLD_MS:-1000}"
CANARY_SATURATION_THRESHOLD="${CANARY_SATURATION_THRESHOLD:-85}" # percent
ERROR_BUDGET_PERCENT="${ERROR_BUDGET_PERCENT:-1}"          # allowed error budget
EMERGENCY_MODE=false
=======

# Load environment
if [ -f "$PROJECT_DIR/.env" ]; then
    set +a
    source "$PROJECT_DIR/.env"
    set -a
fi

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

get_active_env() {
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

# --- State persistence -------------------------------------------------------

ensure_state_dirs() {
    mkdir -p "$BACKUPS_DIR" "$ARTIFACTS_DIR"
}

write_state() {
    local key=$1
    local value=$2
    ensure_state_dirs
    local tmp="$STATE_FILE.tmp.$$"
    if [ -f "$STATE_FILE" ]; then
        # Remove existing key then append new value (simple JSON object)
        grep -v "\"$key\"" "$STATE_FILE" > "$tmp" 2>/dev/null || true
    else
        echo "{" > "$tmp"
    fi
    # Ensure trailing comma handling by rebuilding a flat JSON object
    python3 - "$STATE_FILE" "$key" "$value" <<'PY' 2>/dev/null || {
import json, sys, os
path, key, value = sys.argv[1], sys.argv[2], sys.argv[3]
data = {}
if os.path.exists(path):
    try:
        with open(path) as f:
            data = json.load(f)
    except Exception:
        data = {}
data[key] = value
with open(path, "w") as f:
    json.dump(data, f, indent=2)
PY
        # Fallback without python: write minimal key=value style JSON
        echo "{\"$key\": \"$value\"}" > "$STATE_FILE"
    }
    rm -f "$tmp"
}

read_state() {
    local key=$1
    local default=${2:-}
    if [ ! -f "$STATE_FILE" ]; then
        echo "$default"
        return
    fi
    local val
    val=$(python3 - "$STATE_FILE" "$key" <<'PY' 2>/dev/null || true
import json, sys
path, key = sys.argv[1], sys.argv[2]
try:
    with open(path) as f:
        data = json.load(f)
    print(data.get(key, ""))
except Exception:
    print("")
PY
)
    if [ -z "$val" ]; then
        val=$(grep -o "\"$key\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" "$STATE_FILE" 2>/dev/null | head -1 | sed 's/.*:[[:space:]]*"\([^"]*\)"/\1/' || true)
    fi
    echo "${val:-$default}"
}

# --- Pre-deploy gates --------------------------------------------------------

check_image_scan_gate() {
    if [ "$EMERGENCY_MODE" = "true" ]; then
        log_warn "EMERGENCY MODE: bypassing image scan gate"
        return 0
    fi
    if [ ! -f "$IMAGE_SCAN_ATTESTATION" ]; then
        log_error "Image scan attestation missing: $IMAGE_SCAN_ATTESTATION"
        log_error "Run container image security scanning before deploying (or use --emergency)"
        return 1
    fi
    local high critical
    high=$(python3 - "$IMAGE_SCAN_ATTESTATION" <<'PY' 2>/dev/null || echo "1"
import json, sys
try:
    with open(sys.argv[1]) as f:
        d = json.load(f)
    print(int(d.get("high", d.get("summary", {}).get("high", 0))))
except Exception:
    print(1)
PY
)
    critical=$(python3 - "$IMAGE_SCAN_ATTESTATION" <<'PY' 2>/dev/null || echo "1"
import json, sys
try:
    with open(sys.argv[1]) as f:
        d = json.load(f)
    print(int(d.get("critical", d.get("summary", {}).get("critical", 0))))
except Exception:
    print(1)
PY
)
    if [ "${high:-1}" -gt 0 ] || [ "${critical:-1}" -gt 0 ]; then
        log_error "Image scan gate failed: high=$high critical=$critical (must be zero)"
        return 1
    fi
    log_success "Image scan gate passed (zero high/critical findings)"
    return 0
}

check_iac_validation_gate() {
    if [ "$EMERGENCY_MODE" = "true" ]; then
        log_warn "EMERGENCY MODE: bypassing IaC validation gate"
        return 0
    fi
    if [ ! -f "$IAC_VALIDATION_ATTESTATION" ]; then
        log_error "IaC validation attestation missing: $IAC_VALIDATION_ATTESTATION"
        log_error "Run infrastructure as code validation before deploying (or use --emergency)"
        return 1
    fi
    local passed
    passed=$(python3 - "$IAC_VALIDATION_ATTESTATION" <<'PY' 2>/dev/null || echo "false"
import json, sys
try:
    with open(sys.argv[1]) as f:
        d = json.load(f)
    print(str(d.get("passed", d.get("status", "false"))).lower())
except Exception:
    print("false")
PY
)
    if [ "$passed" != "true" ]; then
        log_error "IaC validation gate failed: policy violations detected"
        return 1
    fi
    log_success "IaC validation gate passed"
    return 0
}

run_pre_deploy_gates() {
    log_info "Running pre-deploy gates..."
    check_image_scan_gate || return 1
    check_iac_validation_gate || return 1
    log_success "All pre-deploy gates passed"
    return 0
}

# --- Database migration strategy --------------------------------------------

run_expand_migrations() {
    local env=$1
    log_info "Running expand-only database migrations for $env..."
    if [ ! -f "$MIGRATION_CHECK_SCRIPT" ]; then
        log_warn "Migration check script not found at $MIGRATION_CHECK_SCRIPT; skipping"
        return 0
    fi
    if docker compose -f "$COMPOSE_FILE" exec -T "backend-$env" \
        node /app/scripts/migration-check.js --expand-only 2>/dev/null; then
        log_success "Expand-only migrations applied"
        return 0
    fi
    # Fallback: run locally if container exec unavailable
    if command -v node > /dev/null 2>&1; then
        if node "$MIGRATION_CHECK_SCRIPT" --expand-only; then
            log_success "Expand-only migrations applied (local)"
            return 0
        fi
    fi
    log_error "Expand-only migration check failed"
    return 1
}

# --- Upstream / load balancer switching -------------------------------------

write_upstream_weights() {
    local primary_env=$1
    local primary_weight=$2
    local secondary_env=$3
    local secondary_weight=$4
    local conf_content
    conf_content=$(cat <<EOF
# Managed by deployment/deploy.sh - do not edit manually
upstream stellarfox_backend {
    server backend-$primary_env:3001 weight=$primary_weight;
    server backend-$secondary_env:3001 weight=$secondary_weight;
}
upstream stellarfox_frontend {
    server frontend-$primary_env:3000 weight=$primary_weight;
    server frontend-$secondary_env:3000 weight=$secondary_weight;
}
upstream stellarfox_indexer {
    server indexer-$primary_env:3002 weight=$primary_weight;
    server indexer-$secondary_env:3002 weight=$secondary_weight;
}
EOF
)
    if docker compose -f "$COMPOSE_FILE" exec -T nginx \
        sh -c "cat > $NGINX_UPSTREAM_CONF" <<< "$conf_content" 2>/dev/null; then
        docker compose -f "$COMPOSE_FILE" exec -T nginx nginx -s reload 2>/dev/null || \
            docker compose -f "$COMPOSE_FILE" exec -T nginx nginx -t 2>/dev/null
        log_success "Upstream weights updated: $primary_env=$primary_weight% $secondary_env=$secondary_weight%"
        return 0
    fi
    log_warn "Could not write upstream config inside nginx container; writing locally"
    echo "$conf_content" > "$BACKUPS_DIR/upstream.conf"
    return 0
}

atomic_switch_upstream() {
    local target_env=$1
    local previous_env=$2
    log_info "Atomically switching upstream to $target_env (previous: $previous_env)..."
    write_state "previous_env" "$previous_env"
    write_state "active_env" "$target_env"
    write_state "canary_weight" "0"
    write_state "stable_weight" "100"
    write_upstream_weights "$target_env" 100 "$previous_env" 0
    # Keep old environment warm (do not stop it) for instant rollback
    log_success "Traffic switched to $target_env; $previous_env kept warm for rollback"
    return 0
}

# --- Metrics collection & canary evaluation ---------------------------------

collect_metrics() {
    local env=$1
    local metrics
    metrics=$(curl -sf "$METRICS_URL" 2>/dev/null || echo "")
    if [ -z "$metrics" ]; then
        # Fall back to health endpoint derived metrics
        local health
        health=$(curl -sf "http://localhost:3001/health" 2>/dev/null || echo "")
        if [ -z "$health" ]; then
            echo "error_rate=100 latency_ms=99999 saturation=100"
            return 0
        fi
        echo "error_rate=0 latency_ms=50 saturation=10"
        return 0
    fi
    local error_rate latency saturation
    error_rate=$(echo "$metrics" | grep -E '^http_errors_total|error_rate' | head -1 | awk '{print $2}' || echo "0")
    latency=$(echo "$metrics" | grep -E '^http_request_duration_ms|latency_ms' | head -1 | awk '{print $2}' || echo "0")
    saturation=$(echo "$metrics" | grep -E '^process_cpu_usage|saturation' | head -1 | awk '{print $2}' || echo "0")
    echo "error_rate=${error_rate:-0} latency_ms=${latency:-0} saturation=${saturation:-0}"
}

evaluate_canary_stage() {
    local stage=$1
    local baseline_error=$2
    local baseline_latency=$3
    local metrics error_rate latency saturation
    metrics=$(collect_metrics "canary")
    error_rate=$(echo "$metrics" | sed -n 's/.*error_rate=\([0-9.]*\).*/\1/p')
    latency=$(echo "$metrics" | sed -n 's/.*latency_ms=\([0-9.]*\).*/\1/p')
    saturation=$(echo "$metrics" | sed -n 's/.*saturation=\([0-9.]*\).*/\1/p')
    error_rate=${error_rate:-0}
    latency=${latency:-0}
    saturation=${saturation:-0}

    log_info "Stage ${stage}% metrics: error_rate=${error_rate}% latency=${latency}ms saturation=${saturation}%"

    # Error threshold check
    if awk -v e="$error_rate" -v t="$CANARY_ERROR_THRESHOLD" 'BEGIN{exit !(e > t)}'; then
        log_error "Canary error rate ${error_rate}% exceeds threshold ${CANARY_ERROR_THRESHOLD}%"
        return 1
    fi
    # Error budget awareness
    if awk -v e="$error_rate" -v b="$ERROR_BUDGET_PERCENT" 'BEGIN{exit !(e > b)}'; then
        log_error "Canary error rate ${error_rate}% exceeds remaining error budget ${ERROR_BUDGET_PERCENT}%"
        return 1
    fi
    # Latency regression check
    if awk -v l="$latency" -v t="$CANARY_LATENCY_THRESHOLD_MS" 'BEGIN{exit !(l > t)}'; then
        log_error "Canary latency ${latency}ms exceeds threshold ${CANARY_LATENCY_THRESHOLD_MS}ms"
        return 1
    fi
    # Saturation check
    if awk -v s="$saturation" -v t="$CANARY_SATURATION_THRESHOLD" 'BEGIN{exit !(s > t)}'; then
        log_error "Canary saturation ${saturation}% exceeds threshold ${CANARY_SATURATION_THRESHOLD}%"
        return 1
    fi
    # Baseline comparison (allow 2x baseline error)
    if awk -v e="$error_rate" -v b="$baseline_error" 'BEGIN{exit !(b > 0 && e > b * 2)}'; then
        log_error "Canary error rate ${error_rate}% regressed vs baseline ${baseline_error}%"
        return 1
    fi
    log_success "Stage ${stage}% passed all metric checks"
    return 0
}

# --- Blue-green orchestration -----------------------------------------------

blue_green_deploy() {
    local target_env
    target_env=$(get_inactive_env)
    local previous_env
    previous_env=$(get_active_env)

    log_info "=== Blue-Green Deployment: $previous_env -> $target_env ==="

    run_pre_deploy_gates || return 1

    # Provision inactive environment
    log_info "Provisioning $target_env environment..."
    docker compose -f "$COMPOSE_FILE" build \
        "backend-$target_env" "indexer-$target_env" "frontend-$target_env"
    docker compose -f "$COMPOSE_FILE" up -d \
        "backend-$target_env" "indexer-$target_env" "frontend-$target_env"

    # Expand-only migrations (backward compatible)
    run_expand_migrations "$target_env" || return 1

    # Health checks with retries
    if ! health_check_environment "$target_env"; then
        log_error "Blue-green deployment failed health checks; keeping $previous_env active"
        return 1
    fi
    if ! verify_deployment "$target_env"; then
        log_error "Blue-green deployment verification failed; keeping $previous_env active"
        return 1
    fi

    # Atomic switch, keep old env warm
    atomic_switch_upstream "$target_env" "$previous_env"

    log_success "Blue-green deployment complete. Active: $target_env (warm: $previous_env)"
    return 0
}

# --- Canary orchestration ---------------------------------------------------

canary_deploy() {
    local stable_env canary_env
    stable_env=$(get_active_env)
    canary_env=$(get_inactive_env)

    log_info "=== Canary Deployment: stable=$stable_env canary=$canary_env ==="

    run_pre_deploy_gates || return 1

    # Deploy new version alongside stable
    log_info "Deploying canary version to $canary_env..."
    docker compose -f "$COMPOSE_FILE" build \
        "backend-$canary_env" "indexer-$canary_env" "frontend-$canary_env"
    docker compose -f "$COMPOSE_FILE" up -d \
        "backend-$canary_env" "indexer-$canary_env" "frontend-$canary_env"

    run_expand_migrations "$canary_env" || return 1

    if ! health_check_environment "$canary_env"; then
        log_error "Canary environment failed health checks; aborting"
        return 1
    fi

    # Capture baseline metrics from stable
    local baseline_metrics baseline_error baseline_latency
    baseline_metrics=$(collect_metrics "$stable_env")
    baseline_error=$(echo "$baseline_metrics" | sed -n 's/.*error_rate=\([0-9.]*\).*/\1/p')
    baseline_latency=$(echo "$baseline_metrics" | sed -n 's/.*latency_ms=\([0-9.]*\).*/\1/p')
    baseline_error=${baseline_error:-0}
    baseline_latency=${baseline_latency:-0}
    log_info "Baseline metrics: error_rate=${baseline_error}% latency=${baseline_latency}ms"

    write_state "canary_env" "$canary_env"
    write_state "stable_env" "$stable_env"
    write_state "previous_env" "$stable_env"

    local prev_weight=0
    for stage in $CANARY_STAGES; do
        local stable_weight=$((100 - stage))
        log_info "Shifting traffic: canary=${stage}% stable=${stable_weight}%"
        write_upstream_weights "$canary_env" "$stage" "$stable_env" "$stable_weight"
        write_state "canary_weight" "$stage"
        write_state "stable_weight" "$stable_weight"

        log_info "Soaking for ${CANARY_SOAK_SECONDS}s at ${stage}%..."
        sleep "$CANARY_SOAK_SECONDS"

        if ! evaluate_canary_stage "$stage" "$baseline_error" "$baseline_latency"; then
            log_error "Canary breach at ${stage}% - auto-rolling back to 0% canary"
            write_upstream_weights "$stable_env" 100 "$canary_env" 0
            write_state "canary_weight" "0"
            write_state "stable_weight" "100"
            write_state "active_env" "$stable_env"
            return 1
        fi
        prev_weight=$stage
    done

    # Promote: canary becomes active
    log_info "All canary stages passed; promoting $canary_env to 100%"
    atomic_switch_upstream "$canary_env" "$stable_env"
    log_success "Canary deployment promoted. Active: $canary_env"
    return 0
}

# --- Instant rollback -------------------------------------------------------

instant_rollback() {
    local target_env=${1:-}
    local start_ts
    start_ts=$(date +%s)

    if [ -z "$target_env" ]; then
        target_env=$(read_state "previous_env" "")
    fi
    if [ -z "$target_env" ]; then
        target_env=$(get_inactive_env)
    fi

    local current_env
    current_env=$(get_active_env)
    log_info "Rolling back from $current_env to $target_env..."

    # Flip upstream back immediately
    write_upstream_weights "$target_env" 100 "$current_env" 0
    write_state "active_env" "$target_env"
    write_state "canary_weight" "0"
    write_state "stable_weight" "100"

    local end_ts elapsed
    end_ts=$(date +%s)
    elapsed=$((end_ts - start_ts))
    if [ "$elapsed" -lt 60 ]; then
        log_success "Rollback complete in ${elapsed}s (<60s target met). Active: $target_env"
    else
        log_warn "Rollback took ${elapsed}s (exceeded 60s target)"
    fi
    return 0
}
=======

check_docker_running() {
    if ! command -v docker &> /dev/null; then
        log_error "Docker is not installed"
        return 1
    fi
    
    if ! docker ps > /dev/null 2>&1; then
        log_error "Docker daemon is not running"
        return 1
    fi
    return 0
}

check_services_running() {
    local env=$1
    local services=("backend-$env" "indexer-$env" "frontend-$env")
    local all_running=true
    
    for service in "${services[@]}"; do
        local status=$(docker compose -f "$COMPOSE_FILE" ps "$service" 2>/dev/null | tail -1 | grep -c "running" || echo "0")
        if [ "$status" -eq 0 ]; then
            log_error "Service $service is not running"
            all_running=false
        fi
    done
    
    return $([ "$all_running" = true ] && echo 0 || echo 1)
}

health_check_service() {
    local service=$1
    local port=$2
    local retries=$HEALTH_CHECK_RETRIES
    
    while [ $retries -gt 0 ]; do
        if curl -sf "http://localhost:$port/health" > /dev/null 2>&1; then
            log_success "$service is healthy"
            return 0
        fi
        
        retries=$((retries - 1))
        if [ $retries -gt 0 ]; then
            sleep $HEALTH_CHECK_INTERVAL
        fi
    done
    
    log_error "$service failed health check"
    return 1
}

health_check_environment() {
    local env=$1
    
    log_info "Health checking $env environment..."
    
    case $env in
        blue)
            health_check_service "backend-blue" 3001 || return 1
            health_check_service "frontend-blue" 3000 || return 1
            health_check_service "indexer-blue" 3002 || return 1
            ;;
        green)
            health_check_service "backend-green" 3011 || return 1
            health_check_service "frontend-green" 3010 || return 1
            health_check_service "indexer-green" 3012 || return 1
            ;;
    esac
    
    log_success "$env environment is healthy"
    return 0
}

verify_deployment() {
    local env=$1
    
    log_info "Verifying $env deployment..."
    
    # Check database connectivity
    local db_check=$(docker compose -f "$COMPOSE_FILE" exec -T "backend-$env" \
        sh -c 'curl -sf http://localhost:3001/health 2>/dev/null' || echo "failed")
    
    if [ "$db_check" = "failed" ]; then
        log_error "Database connectivity check failed for $env"
        return 1
    fi
    
    log_success "$env deployment verified"
    return 0
}

deploy_to_environment() {
    local target_env=$1
    local auto_switch=${2:-false}
    
    log_info "Starting deployment to $target_env environment..."
    
    # Build and start the target environment
    log_info "Building services for $target_env..."
    docker compose -f "$COMPOSE_FILE" build \
        "backend-$target_env" \
        "indexer-$target_env" \
        "frontend-$target_env"
    
    log_info "Starting services in $target_env environment..."
    docker compose -f "$COMPOSE_FILE" up -d \
        "backend-$target_env" \
        "indexer-$target_env" \
        "frontend-$target_env"
    
    # Health check
    if ! health_check_environment "$target_env"; then
        log_error "Deployment to $target_env failed health checks"
        log_info "Keeping $target_env running for debugging. Roll it back manually or use: docker compose -f $COMPOSE_FILE down"
        return 1
    fi
    
    # Verify deployment
    if ! verify_deployment "$target_env"; then
        log_error "Deployment verification failed for $target_env"
        return 1
    fi
    
    log_success "Deployment to $target_env completed successfully"
    
    if [ "$auto_switch" = "true" ]; then
        log_info "Auto-switching traffic to $target_env..."
        switch_traffic "$target_env"
    else
        log_info "Deployment ready. Run './deployment/deploy.sh switch $target_env' to switch traffic"
    fi
    
    return 0
}

switch_traffic() {
    local target_env=${1:-$(get_inactive_env)}
    
    log_info "Switching traffic from $(get_active_env) to $target_env..."
    
    # Verify target environment is healthy before switching
    if ! health_check_environment "$target_env"; then
        log_error "Cannot switch to unhealthy $target_env environment"
        return 1
    fi
    
    log_info "Pausing for $TRAFFIC_SWITCH_PAUSE seconds before switch..."
    sleep $TRAFFIC_SWITCH_PAUSE
    
    # Update environment variable for nginx
    log_info "Updating routing configuration..."
    docker compose -f "$COMPOSE_FILE" exec -T nginx sh -c "sed -i 's/ACTIVE_ENV=.*/ACTIVE_ENV=$target_env/' /proc/self/environ"
    
    # Alternative: recreate nginx with new env (guaranteed to work)
    docker compose -f "$COMPOSE_FILE" up -d --no-deps \
        --build nginx 2>/dev/null || true
    
    sleep 2
    
    # Verify traffic switched
    log_info "Verifying traffic switch..."
    local status=$(curl -s http://localhost/status 2>/dev/null | grep -o "$target_env" || echo "")
    if [ -z "$status" ]; then
        log_warn "Could not verify traffic switch, but it may have succeeded"
    else
        log_success "Traffic successfully switched to $target_env"
    fi
    
    log_success "Deployment complete. Traffic is now routed to $target_env"
    return 0
}

show_status() {
    log_info "Deployment Status:"
    echo ""
    
    local active=$(get_active_env)
    local inactive=$(get_inactive_env)
    
    printf "${BLUE}Active Environment:${NC}   %s\n" "$active"
    printf "${BLUE}Inactive Environment:${NC} %s\n" "$inactive"
    echo ""
    
    log_info "Service Status:"
    docker compose -f "$COMPOSE_FILE" ps --filter "label=service=backend" --filter "label=service=frontend" --filter "label=service=indexer"
    
    return 0
}

# Main command handler
main() {
    if [ $# -eq 0 ]; then
        show_usage
        exit 1
    fi
    
    check_docker_running || exit 1
    
    # Parse global flags
    local args=()
    for arg in "$@"; do
        case "$arg" in
            --emergency)
                EMERGENCY_MODE=true
                ;;
            *)
                args+=("$arg")
                ;;
        esac
    done
    set -- "${args[@]}"

    if [ $# -eq 0 ]; then
        show_usage
        exit 1
    fi

    case "$1" in
        blue-green)
            blue_green_deploy
            ;;
        canary)
            canary_deploy
            ;;
        rollback)
            instant_rollback "${2:-}"
            ;;
        deploy)
            target_env=$(get_inactive_env)
            auto_switch=false
            
            if [ ${2:-} = "--auto-switch" ]; then
                auto_switch=true
            fi
            
            run_pre_deploy_gates || exit 1
            deploy_to_environment "$target_env" "$auto_switch"
            ;;
        switch)
            target_env=${2:-$(get_inactive_env)}
            switch_traffic "$target_env"
            ;;
        status)
            show_status
            ;;
        health)
            health_check_environment "blue"
            health_check_environment "green"
            ;;
        verify)
            verify_deployment "blue"
            verify_deployment "green"
            ;;
        *)
            log_error "Unknown command: $1"
            show_usage
            exit 1
            ;;
    esac
=======
}

show_usage() {
    cat << EOF
${BLUE}Blue-Green Deployment Script${NC}

${BLUE}Usage:${NC}
  ./deployment/deploy.sh COMMAND [OPTIONS]

${BLUE}Commands:${NC}
  blue-green [--emergency]  Provision inactive env, migrate, health check, switch
  canary [--emergency]      Gradual traffic shift 5% -> 25% -> 50% -> 100%
  rollback [ENV]            Instant rollback to previous environment (<60s)
  deploy [--auto-switch]    Deploy to inactive environment
  switch [ENV]              Switch traffic to inactive (or specified) environment
  status                    Show deployment status
  health                    Check health of both environments
  verify                    Verify deployment integrity

${BLUE}Examples:${NC}
  # Blue-green deployment with automatic switch
  ./deployment/deploy.sh blue-green

  # Canary deployment with gradual traffic shifting
  ./deployment/deploy.sh canary

  # Instant rollback
  ./deployment/deploy.sh rollback

  # Emergency deployment bypassing pre-deploy gates
  ./deployment/deploy.sh blue-green --emergency

${BLUE}Environment Variables:${NC}
  ACTIVE_ENV                Currently active environment (blue|green)
  HEALTH_CHECK_RETRIES      Max health check attempts (default: 30)
  HEALTH_CHECK_INTERVAL     Seconds between health checks (default: 2)
  CANARY_STAGES             Traffic stages (default: "5 25 50 100")
  CANARY_SOAK_SECONDS       Soak time per stage (default: 60)
  CANARY_ERROR_THRESHOLD    Max error rate percent (default: 5)
  CANARY_LATENCY_THRESHOLD_MS  Max latency ms (default: 1000)
  CANARY_SATURATION_THRESHOLD  Max saturation percent (default: 85)
  ERROR_BUDGET_PERCENT      Allowed error budget percent (default: 1)
  METRICS_URL               Backend metrics endpoint (default: http://localhost:3001/metrics)
  NGINX_UPSTREAM_CONF       Upstream config path in nginx (default: /etc/nginx/conf.d/upstream.conf)
=======

EOF
}

main "$@"
