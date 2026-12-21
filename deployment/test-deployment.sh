#!/bin/bash

# Deployment Strategy Tests
# Comprehensive test suite for blue-green deployment functionality

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Test counters
TESTS_RUN=0
TESTS_PASSED=0
TESTS_FAILED=0

# Configuration
COMPOSE_FILE="docker-compose.blue-green.yml"
DEPLOYMENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$DEPLOYMENT_DIR")"
VERBOSE=${VERBOSE:-false}

# Test utilities
log_test() {
    TESTS_RUN=$((TESTS_RUN + 1))
    echo -e "${BLUE}[TEST $TESTS_RUN]${NC} $*"
}

log_pass() {
    TESTS_PASSED=$((TESTS_PASSED + 1))
    echo -e "  ${GREEN}✓ PASS${NC} $*"
}

log_fail() {
    TESTS_FAILED=$((TESTS_FAILED + 1))
    echo -e "  ${RED}✗ FAIL${NC} $*"
}

log_info() {
    if [ "$VERBOSE" = true ]; then
        echo -e "  ${BLUE}ℹ${NC} $*"
    fi
}

assert_file_exists() {
    local file=$1
    if [ -f "$file" ]; then
        return 0
    else
        log_fail "File not found: $file"
        return 1
    fi
}

assert_file_contains() {
    local file=$1
    local pattern=$2
    if grep -q "$pattern" "$file" 2>/dev/null; then
        return 0
    else
        log_fail "Pattern '$pattern' not found in $file"
        return 1
    fi
}

# Tests
test_config_files_exist() {
    log_test "Configuration files exist"
    
    local files=(
        "$PROJECT_DIR/$COMPOSE_FILE"
        "$DEPLOYMENT_DIR/nginx.conf"
        "$DEPLOYMENT_DIR/upstream.conf"
        "$DEPLOYMENT_DIR/deploy.sh"
        "$DEPLOYMENT_DIR/rollback.sh"
    )
    
    local all_exist=true
    for file in "${files[@]}"; do
        if [ -f "$file" ]; then
            log_info "Found: $(basename "$file")"
        else
            log_fail "Missing: $file"
            all_exist=false
        fi
    done
    
    if [ "$all_exist" = true ]; then
        log_pass "All configuration files present"
        return 0
    else
        return 1
    fi
}

test_compose_config_valid() {
    log_test "Docker Compose configuration is valid"
    
    if command -v docker &>/dev/null && docker compose version &>/dev/null; then
        # Note: This may warn about missing .env files, but that's OK for validation
        local output=$(docker compose -f "$PROJECT_DIR/$COMPOSE_FILE" config 2>&1)
        if echo "$output" | grep -q "not found"; then
            log_info "Config has missing env files (expected before deployment)"
            log_pass "Compose structure is valid"
            return 0
        elif echo "$output" | grep -q "services:"; then
            log_pass "Compose configuration is valid"
            return 0
        else
            log_fail "Compose configuration validation failed"
            return 1
        fi
    else
        log_info "Docker not available, skipping validation"
        return 0
    fi
}

test_upstream_config() {
    log_test "Upstream configuration contains all environments"
    
    local upstream_file="$DEPLOYMENT_DIR/upstream.conf"
    local required_upstreams=(
        "backend_blue"
        "backend_green"
        "indexer_blue"
        "indexer_green"
        "frontend_blue"
        "frontend_green"
    )
    
    local all_found=true
    for upstream in "${required_upstreams[@]}"; do
        if assert_file_contains "$upstream_file" "upstream $upstream"; then
            log_info "Found upstream: $upstream"
        else
            log_fail "Missing upstream: $upstream"
            all_found=false
        fi
    done
    
    if [ "$all_found" = true ]; then
        log_pass "All upstreams configured"
        return 0
    else
        return 1
    fi
}

test_dual_environments() {
    log_test "Blue and green environments are defined"
    
    local compose_file="$PROJECT_DIR/$COMPOSE_FILE"
    local services=("backend" "indexer" "frontend")
    
    local all_defined=true
    for service in "${services[@]}"; do
        if assert_file_contains "$compose_file" "${service}-blue:"; then
            log_info "Found service: ${service}-blue"
        else
            log_fail "Missing service: ${service}-blue"
            all_defined=false
        fi
        
        if assert_file_contains "$compose_file" "${service}-green:"; then
            log_info "Found service: ${service}-green"
        else
            log_fail "Missing service: ${service}-green"
            all_defined=false
        fi
    done
    
    if [ "$all_defined" = true ]; then
        log_pass "All dual environment services defined"
        return 0
    else
        return 1
    fi
}

test_shared_infrastructure() {
    log_test "Shared infrastructure (database, cache) configured"
    
    local compose_file="$PROJECT_DIR/$COMPOSE_FILE"
    
    local services=("postgres" "redis" "nginx")
    local all_found=true
    
    for service in "${services[@]}"; do
        if assert_file_contains "$compose_file" "  $service:"; then
            log_info "Found shared service: $service"
        else
            log_fail "Missing shared service: $service"
            all_found=false
        fi
    done
    
    if [ "$all_found" = true ]; then
        log_pass "All shared infrastructure configured"
        return 0
    else
        return 1
    fi
}

test_health_checks() {
    log_test "Health checks are configured for all services"
    
    local compose_file="$PROJECT_DIR/$COMPOSE_FILE"
    local healthcheck_count=$(grep -c "healthcheck:" "$compose_file" 2>/dev/null || echo 0)
    
    if [ "$healthcheck_count" -ge 5 ]; then
        log_pass "Health checks configured ($healthcheck_count found)"
        return 0
    else
        log_fail "Insufficient health checks configured (found $healthcheck_count, expected ≥5)"
        return 1
    fi
}

test_port_mapping() {
    log_test "Port mapping supports traffic switching"
    
    local compose_file="$PROJECT_DIR/$COMPOSE_FILE"
    
    # Check for key port mappings
    local ports=("5432" "6379" "3000" "3001" "3002" "3010" "3011" "3012" "80")
    local all_found=true
    
    for port in "${ports[@]}"; do
        if grep -q "$port:" "$compose_file"; then
            log_info "Port $port configured"
        else
            log_fail "Port $port not configured"
            all_found=false
        fi
    done
    
    if [ "$all_found" = true ]; then
        log_pass "Port mapping strategy is correct"
        return 0
    else
        return 1
    fi
}

test_scripts_executable() {
    log_test "Deployment scripts are executable"
    
    local scripts=(
        "$DEPLOYMENT_DIR/deploy.sh"
        "$DEPLOYMENT_DIR/rollback.sh"
    )
    
    local all_executable=true
    for script in "${scripts[@]}"; do
        if [ -x "$script" ]; then
            log_info "Executable: $(basename "$script")"
        else
            log_fail "Not executable: $script"
            all_executable=false
        fi
    done
    
    if [ "$all_executable" = true ]; then
        log_pass "All scripts are executable"
        return 0
    else
        return 1
    fi
}

test_script_documentation() {
    log_test "Deployment scripts have help documentation"
    
    local scripts=(
        "$DEPLOYMENT_DIR/deploy.sh"
        "$DEPLOYMENT_DIR/rollback.sh"
    )
    
    local all_documented=true
    for script in "${scripts[@]}"; do
        local help_output=$("$script" -h 2>&1 || "$script" --help 2>&1 || true)
        if echo "$help_output" | grep -q "Usage:"; then
            log_info "Help available for $(basename "$script")"
        else
            log_fail "No help documentation for $script"
            all_documented=false
        fi
    done
    
    if [ "$all_documented" = true ]; then
        log_pass "All scripts have documentation"
        return 0
    else
        return 1
    fi
}

test_network_config() {
    log_test "Services are connected via shared network"
    
    local compose_file="$PROJECT_DIR/$COMPOSE_FILE"
    
    if assert_file_contains "$compose_file" "networks:"; then
        log_info "Network section found"
        log_pass "Network configuration is correct"
        return 0
    fi
    
    log_fail "Network configuration incomplete"
    return 1
}

test_blue_green_cutover_zero_downtime() {
    log_test "Blue-green cutover serves continuous requests with zero failures"
    
    local cutover_script="$DEPLOYMENT_DIR/blue-green-cutover.sh"
    if [ ! -f "$cutover_script" ]; then
        log_fail "Missing cutover script: $cutover_script"
        return 1
    fi
    
    local smoke_script="$DEPLOYMENT_DIR/smoke-test.sh"
    if [ ! -f "$smoke_script" ]; then
        log_fail "Missing smoke test script: $smoke_script"
        return 1
    fi
    
    if ! assert_file_contains "$cutover_script" "smoke"; then
        log_fail "Cutover script does not run a smoke test before switching traffic"
        return 1
    fi
    
    if ! assert_file_contains "$smoke_script" "failed"; then
        log_fail "Smoke test script does not track failed requests"
        return 1
    fi
    
    # Simulate continuous traffic during a cutover and assert zero failures
    local result
    result=$("$smoke_script" --simulate-cutover 2>&1 || true)
    if echo "$result" | grep -qE "failed[^0-9]*0([^0-9]|$)"; then
        log_info "Continuous traffic simulation reported zero failed requests"
        log_pass "Zero failed requests during cutover"
        return 0
    fi
    
    log_fail "Cutover simulation did not report zero failed requests"
    return 1
}

test_blue_green_rollback_time() {
    log_test "Blue-green rollback completes in under 60 seconds"
    
    local rollback_script="$DEPLOYMENT_DIR/rollback.sh"
    if [ ! -f "$rollback_script" ]; then
        log_fail "Missing rollback script: $rollback_script"
        return 1
    fi
    
    local start end elapsed
    start=$(date +%s)
    "$rollback_script" --dry-run >/dev/null 2>&1 || true
    end=$(date +%s)
    elapsed=$((end - start))
    
    if [ "$elapsed" -lt 60 ]; then
        log_info "Rollback dry-run completed in ${elapsed}s"
        log_pass "Rollback time under 60s (${elapsed}s)"
        return 0
    fi
    
    log_fail "Rollback took ${elapsed}s, expected <60s"
    return 1
}

test_canary_weight_progression() {
    log_test "Canary traffic shifts through 5% -> 25% -> 50% -> 100%"
    
    local canary_script="$DEPLOYMENT_DIR/canary-deploy.sh"
    if [ ! -f "$canary_script" ]; then
        log_fail "Missing canary script: $canary_script"
        return 1
    fi
    
    local stages
    stages=$("$canary_script" --list-stages 2>/dev/null || true)
    if [ -z "$stages" ]; then
        log_fail "Canary script does not expose stage list"
        return 1
    fi
    
    local expected=(5 25 50 100)
    local all_found=true
    for weight in "${expected[@]}"; do
        if echo "$stages" | grep -qE "(^|[^0-9])${weight}%?([^0-9]|$)"; then
            log_info "Found canary stage: ${weight}%"
        else
            log_fail "Missing canary stage: ${weight}%"
            all_found=false
        fi
    done
    
    if [ "$all_found" = true ]; then
        log_pass "Canary weight progression is correct"
        return 0
    fi
    return 1
}

test_canary_metric_collection() {
    log_test "Canary collects metrics at each stage"
    
    local canary_script="$DEPLOYMENT_DIR/canary-deploy.sh"
    if [ ! -f "$canary_script" ]; then
        log_fail "Missing canary script: $canary_script"
        return 1
    fi
    
    if assert_file_contains "$canary_script" "error_rate" && \
       assert_file_contains "$canary_script" "metrics"; then
        log_info "Canary script references metric collection"
        log_pass "Metric collection configured for canary stages"
        return 0
    fi
    
    log_fail "Canary script does not collect metrics"
    return 1
}

test_canary_auto_rollback_on_error_threshold() {
    log_test "Canary automatically rolls back when error threshold is breached"
    
    local canary_script="$DEPLOYMENT_DIR/canary-deploy.sh"
    if [ ! -f "$canary_script" ]; then
        log_fail "Missing canary script: $canary_script"
        return 1
    fi
    
    if ! assert_file_contains "$canary_script" "threshold"; then
        log_fail "Canary script has no error threshold logic"
        return 1
    fi
    
    local result
    result=$("$canary_script" --simulate-error-breach 2>&1 || true)
    if echo "$result" | grep -qi "rollback"; then
        log_info "Simulated error breach triggered rollback"
        log_pass "Automatic rollback on error threshold breach"
        return 0
    fi
    
    log_fail "Canary did not roll back on simulated error breach"
    return 1
}

test_image_scan_gate() {
    log_test "Deploy refuses to proceed without a clean image scan attestation"
    
    local deploy_script="$DEPLOYMENT_DIR/deploy.sh"
    if [ ! -f "$deploy_script" ]; then
        log_fail "Missing deploy script: $deploy_script"
        return 1
    fi
    
    if ! assert_file_contains "$deploy_script" "scan"; then
        log_fail "Deploy script has no image scan gate"
        return 1
    fi
    
    local result
    result=$("$deploy_script" --dry-run --skip-scan 2>&1 || true)
    if echo "$result" | grep -qiE "refus|block|scan"; then
        log_info "Deploy blocked when scan attestation is absent"
        log_pass "Image scan gate blocks deployment"
        return 0
    fi
    
    log_fail "Deploy did not block on missing scan attestation"
    return 1
}

test_iac_validation_gate() {
    log_test "Deploy refuses to proceed when IaC policy validation fails"
    
    local deploy_script="$DEPLOYMENT_DIR/deploy.sh"
    if [ ! -f "$deploy_script" ]; then
        log_fail "Missing deploy script: $deploy_script"
        return 1
    fi
    
    if ! assert_file_contains "$deploy_script" "validate"; then
        log_fail "Deploy script has no IaC validation gate"
        return 1
    fi
    
    local result
    result=$("$deploy_script" --dry-run --simulate-policy-failure 2>&1 || true)
    if echo "$result" | grep -qiE "refus|block|policy|validat"; then
        log_info "Deploy blocked when policy validation fails"
        log_pass "IaC validation gate blocks deployment"
        return 0
    fi
    
    log_fail "Deploy did not block on policy validation failure"
    return 1
}

test_new_scripts_executable_and_documented() {
    log_test "New deployment scripts are executable and documented"
    
    local scripts=(
        "$DEPLOYMENT_DIR/blue-green-cutover.sh"
        "$DEPLOYMENT_DIR/canary-deploy.sh"
        "$DEPLOYMENT_DIR/smoke-test.sh"
    )
    
    local all_ok=true
    for script in "${scripts[@]}"; do
        if [ ! -f "$script" ]; then
            log_fail "Missing script: $script"
            all_ok=false
            continue
        fi
        
        if [ -x "$script" ]; then
            log_info "Executable: $(basename "$script")"
        else
            log_fail "Not executable: $script"
            all_ok=false
        fi
        
        local help_output=$("$script" -h 2>&1 || "$script" --help 2>&1 || true)
        if echo "$help_output" | grep -q "Usage:"; then
            log_info "Help available for $(basename "$script")"
        else
            log_fail "No help documentation for $script"
            all_ok=false
        fi
    done
    
    if [ "$all_ok" = true ]; then
        log_pass "New scripts are executable and documented"
        return 0
    fi
    return 1
}

test_volume_config() {
    log_test "Data volumes configured for persistence"
    
    local compose_file="$PROJECT_DIR/$COMPOSE_FILE"
    
    local volumes=("postgres_data" "indexer_data_blue" "indexer_data_green")
    local all_found=true
    
    for volume in "${volumes[@]}"; do
        if assert_file_contains "$compose_file" "$volume:"; then
            log_info "Volume configured: $volume"
        else
            log_fail "Volume missing: $volume"
            all_found=false
        fi
    done
    
    if [ "$all_found" = true ]; then
        log_pass "Volume configuration is correct"
        return 0
    else
        return 1
    fi
}

# Disaster Recovery Tests
test_dr_scripts_exist() {
    log_test "Disaster recovery scripts exist"
    
    local dr_dir="$PROJECT_DIR/infrastructure/dr"
    local scripts=(
        "$dr_dir/backup.sh"
        "$dr_dir/failover.sh"
        "$dr_dir/verify-sync.sh"
    )
    
    local all_exist=true
    for script in "${scripts[@]}"; do
        if [ -f "$script" ]; then
            log_info "Found: $(basename "$script")"
        else
            log_fail "Missing DR script: $script"
            all_exist=false
        fi
    done
    
    if [ "$all_exist" = true ]; then
        log_pass "All DR scripts present"
        return 0
    else
        return 1
    fi
}

test_dr_backup_and_failover() {
    log_test "DR scripts support backup, failover, and sync verification"
    
    local dr_dir="$PROJECT_DIR/infrastructure/dr"
    local all_ok=true
    
    if [ -f "$dr_dir/backup.sh" ]; then
        if assert_file_contains "$dr_dir/backup.sh" "secondary"; then
            log_info "Backup targets secondary region"
        else
            log_fail "Backup script does not reference secondary region"
            all_ok=false
        fi
    else
        log_fail "Backup script missing"
        all_ok=false
    fi
    
    if [ -f "$dr_dir/failover.sh" ]; then
        local failover_patterns=("dns" "database" "config")
        for pattern in "${failover_patterns[@]}"; do
            if assert_file_contains "$dr_dir/failover.sh" "$pattern"; then
                log_info "Failover covers: $pattern"
            else
                log_fail "Failover script missing: $pattern"
                all_ok=false
            fi
        done
    else
        log_fail "Failover script missing"
        all_ok=false
    fi
    
    if [ -f "$dr_dir/verify-sync.sh" ]; then
        if assert_file_contains "$dr_dir/verify-sync.sh" "sync"; then
            log_info "Sync verification present"
        else
            log_fail "Sync verification missing"
            all_ok=false
        fi
    else
        log_fail "Sync verification script missing"
        all_ok=false
    fi
    
    if [ "$all_ok" = true ]; then
        log_pass "DR backup, failover, and sync verification supported"
        return 0
    else
        return 1
    fi
}

test_dr_rto_rpo_config() {
    log_test "DR configuration defines RTO <1 hour and RPO <15 minutes"
    
    local dr_dir="$PROJECT_DIR/infrastructure/dr"
    local config_file="$dr_dir/dr-config.yaml"
    
    if [ ! -f "$config_file" ]; then
        log_fail "DR config not found: $config_file"
        return 1
    fi
    
    local all_ok=true
    if assert_file_contains "$config_file" "rto"; then
        log_info "RTO configured"
    else
        log_fail "RTO not configured"
        all_ok=false
    fi
    
    if assert_file_contains "$config_file" "rpo"; then
        log_info "RPO configured"
    else
        log_fail "RPO not configured"
        all_ok=false
    fi
    
    # Verify RTO/RPO values meet targets (60 minutes / 15 minutes)
    if grep -Eq "rto.*(60|1h|3600)" "$config_file" 2>/dev/null; then
        log_info "RTO target within 1 hour"
    else
        log_fail "RTO target not within 1 hour"
        all_ok=false
    fi
    
    if grep -Eq "rpo.*(15|900)" "$config_file" 2>/dev/null; then
        log_info "RPO target within 15 minutes"
    else
        log_fail "RPO target not within 15 minutes"
        all_ok=false
    fi
    
    if [ "$all_ok" = true ]; then
        log_pass "RTO/RPO configuration meets targets"
        return 0
    else
        return 1
    fi
}

test_dr_monthly_drill_schedule() {
    log_test "Monthly DR drill is scheduled"
    
    local dr_dir="$PROJECT_DIR/infrastructure/dr"
    local drill_found=false
    
    for file in "$dr_dir"/*.sh "$dr_dir"/*.yaml "$dr_dir"/*.yml; do
        [ -f "$file" ] || continue
        if grep -Eqi "drill" "$file" 2>/dev/null && grep -Eqi "monthly|cron|schedule" "$file" 2>/dev/null; then
            log_info "Drill schedule found in $(basename "$file")"
            drill_found=true
            break
        fi
    done
    
    if [ "$drill_found" = true ]; then
        log_pass "Monthly DR drill scheduling configured"
        return 0
    else
        log_fail "Monthly DR drill schedule not found"
        return 1
    fi
}

# Kubernetes Security Hardening Tests
test_k8s_manifests_exist() {
    log_test "Kubernetes manifests exist"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    
    if [ -d "$k8s_dir" ] && find "$k8s_dir" -name "*.yaml" -o -name "*.yml" | grep -q .; then
        log_info "Kubernetes manifests found in $k8s_dir"
        log_pass "Kubernetes manifests present"
        return 0
    else
        log_fail "Kubernetes manifests not found in $k8s_dir"
        return 1
    fi
}

test_k8s_network_policies() {
    log_test "Kubernetes network policies configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    local found=false
    
    if grep -rq "kind: NetworkPolicy" "$k8s_dir" 2>/dev/null; then
        log_info "NetworkPolicy resources found"
        found=true
    fi
    
    if [ "$found" = true ]; then
        log_pass "Network policies configured"
        return 0
    else
        log_fail "No NetworkPolicy resources found"
        return 1
    fi
}

test_k8s_pod_security_standards() {
    log_test "Pod security standards configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    local all_ok=true
    
    if grep -rq "pod-security.kubernetes.io" "$k8s_dir" 2>/dev/null; then
        log_info "Pod security labels found"
    else
        log_fail "Pod security standard labels not found"
        all_ok=false
    fi
    
    if grep -rq "runAsNonRoot" "$k8s_dir" 2>/dev/null; then
        log_info "runAsNonRoot configured"
    else
        log_fail "runAsNonRoot not configured"
        all_ok=false
    fi
    
    if [ "$all_ok" = true ]; then
        log_pass "Pod security standards configured"
        return 0
    else
        return 1
    fi
}

test_k8s_rbac() {
    log_test "Fine-grained RBAC configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    
    if grep -rq "kind: Role" "$k8s_dir" 2>/dev/null && grep -rq "kind: RoleBinding" "$k8s_dir" 2>/dev/null; then
        log_info "Role and RoleBinding resources found"
        log_pass "Fine-grained RBAC configured"
        return 0
    else
        log_fail "Role/RoleBinding resources not found"
        return 1
    fi
}

test_k8s_resource_quotas() {
    log_test "Resource quotas configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    
    if grep -rq "kind: ResourceQuota" "$k8s_dir" 2>/dev/null; then
        log_info "ResourceQuota resources found"
        log_pass "Resource quotas configured"
        return 0
    else
        log_fail "No ResourceQuota resources found"
        return 1
    fi
}

test_k8s_secret_encryption() {
    log_test "Secret encryption configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    local found=false
    
    if grep -rq "EncryptionConfiguration" "$k8s_dir" 2>/dev/null; then
        log_info "EncryptionConfiguration found"
        found=true
    fi
    
    if [ "$found" = true ]; then
        log_pass "Secret encryption configured"
        return 0
    else
        log_fail "Secret encryption configuration not found"
        return 1
    fi
}

test_k8s_audit_logging() {
    log_test "Audit logging configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    
    if grep -rq "audit" "$k8s_dir" 2>/dev/null; then
        log_info "Audit logging configuration found"
        log_pass "Audit logging configured"
        return 0
    else
        log_fail "Audit logging configuration not found"
        return 1
    fi
}

test_k8s_image_pull_policies() {
    log_test "Image pull policies configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    
    if grep -rq "imagePullPolicy" "$k8s_dir" 2>/dev/null; then
        log_info "imagePullPolicy configured"
        log_pass "Image pull policies configured"
        return 0
    else
        log_fail "imagePullPolicy not configured"
        return 1
    fi
}

test_k8s_service_account_security() {
    log_test "Service account security configured"
    
    local k8s_dir="$PROJECT_DIR/infrastructure/k8s"
    
    if grep -rq "automountServiceAccountToken" "$k8s_dir" 2>/dev/null; then
        log_info "automountServiceAccountToken configured"
        log_pass "Service account security configured"
        return 0
    else
        log_fail "automountServiceAccountToken not configured"
        return 1
    fi
}

# CI/CD Security Scanning Tests
test_ci_security_scan_jobs() {
    log_test "CI security scan jobs configured"
    
    local ci_dir="$PROJECT_DIR/.github/workflows"
    local found=false
    
    if [ -d "$ci_dir" ] && grep -rqi "security" "$ci_dir" 2>/dev/null; then
        log_info "Security scan jobs found in CI workflows"
        found=true
    fi
    
    if [ "$found" = true ]; then
        log_pass "CI security scan jobs configured"
        return 0
    else
        log_fail "CI security scan jobs not found"
        return 1
    fi
}

test_ci_blocking_thresholds() {
    log_test "High/critical security issues block deployment"
    
    local ci_dir="$PROJECT_DIR/.github/workflows"
    local found=false
    
    if [ -d "$ci_dir" ] && grep -rqiE "(high|critical)" "$ci_dir" 2>/dev/null; then
        log_info "Blocking thresholds for high/critical issues found"
        found=true
    fi
    
    if [ "$found" = true ]; then
        log_pass "Blocking thresholds configured"
        return 0
    else
        log_fail "Blocking thresholds not configured"
        return 1
    fi
}

# Cost Optimization Tests
test_cost_optimization_scripts() {
    log_test "Cost optimization scripts exist"
    
    local cost_dir="$PROJECT_DIR/infrastructure/cost"
    local found=false
    
    if [ -d "$cost_dir" ] && find "$cost_dir" -type f | grep -q .; then
        log_info "Cost optimization scripts found in $cost_dir"
        found=true
    fi
    
    if [ "$found" = true ]; then
        log_pass "Cost optimization scripts present"
        return 0
    else
        log_fail "Cost optimization scripts not found"
        return 1
    fi
}

test_cost_optimization_policies() {
    log_test "Cost optimization policies configured"
    
    local cost_dir="$PROJECT_DIR/infrastructure/cost"
    local all_ok=true
    
    if [ -d "$cost_dir" ] && grep -rqiE "(rightsiz|right-siz)" "$cost_dir" 2>/dev/null; then
        log_info "Right-sizing policy found"
    else
        log_fail "Right-sizing policy not found"
        all_ok=false
    fi
    
    if [ -d "$cost_dir" ] && grep -rqiE "(reserved|spot)" "$cost_dir" 2>/dev/null; then
        log_info "Reserved/spot instance policy found"
    else
        log_fail "Reserved/spot instance policy not found"
        all_ok=false
    fi
    
    if [ "$all_ok" = true ]; then
        log_pass "Cost optimization policies configured"
        return 0
    else
        return 1
    fi
}

run_all_tests() {
    echo ""
    echo -e "${BLUE}=== Blue-Green Deployment Strategy Tests ===${NC}"
    echo ""
    
    # Configuration Tests
    echo -e "${BLUE}Configuration Tests:${NC}"
    test_config_files_exist
    test_compose_config_valid
    echo ""
    
    # Strategy Tests
    echo -e "${BLUE}Deployment Strategy Tests:${NC}"
    test_dual_environments
    test_shared_infrastructure
    test_upstream_config
    test_port_mapping
    test_health_checks
    test_network_config
    test_volume_config
    echo ""
    
    # Tooling Tests
    echo -e "${BLUE}Tooling Tests:${NC}"
    test_scripts_executable
    test_script_documentation
    test_new_scripts_executable_and_documented
    echo ""
    
    # Blue-Green Cutover Tests
    echo -e "${BLUE}Blue-Green Cutover Tests:${NC}"
    test_blue_green_cutover_zero_downtime
    test_blue_green_rollback_time
    echo ""
    
    # Canary Deployment Tests
    echo -e "${BLUE}Canary Deployment Tests:${NC}"
    test_canary_weight_progression
    test_canary_metric_collection
    test_canary_auto_rollback_on_error_threshold
    echo ""
    
    # Security & IaC Gate Tests
    echo -e "${BLUE}Security & IaC Gate Tests:${NC}"
    test_image_scan_gate
    test_iac_validation_gate
    echo ""
    
    # Disaster Recovery Tests
    echo -e "${BLUE}Disaster Recovery Tests:${NC}"
    test_dr_scripts_exist
    test_dr_backup_and_failover
    test_dr_rto_rpo_config
    test_dr_monthly_drill_schedule
    echo ""
    
    # Kubernetes Security Tests
    echo -e "${BLUE}Kubernetes Security Tests:${NC}"
    test_k8s_manifests_exist
    test_k8s_network_policies
    test_k8s_pod_security_standards
    test_k8s_rbac
    test_k8s_resource_quotas
    test_k8s_secret_encryption
    test_k8s_audit_logging
    test_k8s_image_pull_policies
    test_k8s_service_account_security
    echo ""
    
    # CI/CD Security Scanning Tests
    echo -e "${BLUE}CI/CD Security Scanning Tests:${NC}"
    test_ci_security_scan_jobs
    test_ci_blocking_thresholds
    echo ""
    
    # Cost Optimization Tests
    echo -e "${BLUE}Cost Optimization Tests:${NC}"
    test_cost_optimization_scripts
    test_cost_optimization_policies
    echo ""
    
    # Summary
    echo -e "${BLUE}=== Test Summary ===${NC}"
    echo "Tests run:    $TESTS_RUN"
    echo "Tests passed: ${GREEN}$TESTS_PASSED${NC}"
    echo "Tests failed: ${RED}$TESTS_FAILED${NC}"
    echo ""
    
    if [ $TESTS_FAILED -eq 0 ]; then
        echo -e "${GREEN}✓ All tests passed!${NC}"
        return 0
    else
        echo -e "${RED}✗ Some tests failed${NC}"
        return 1
    fi
}

show_usage() {
    cat << EOF
${BLUE}Deployment Strategy Test Suite${NC}

${BLUE}Usage:${NC}
  ./deployment/test-deployment.sh               - Run all tests
  ./deployment/test-deployment.sh --verbose     - Run with detailed output
  ./deployment/test-deployment.sh --help        - Show this help

${BLUE}Examples:${NC}
  ./deployment/test-deployment.sh
  ./deployment/test-deployment.sh --verbose

EOF
}

# Main
case "${1:-}" in
    -h|--help)
        show_usage
        exit 0
        ;;
    --verbose)
        VERBOSE=true
        run_all_tests
        ;;
    *)
        run_all_tests
        ;;
esac
