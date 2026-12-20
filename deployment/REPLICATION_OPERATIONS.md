# Replication Operations Guide

## Quick Start

### Local Development (Docker)

```bash
# Start the full HA stack
docker-compose -f docker-compose.replication.yml up -d

# Wait for services to be healthy
docker-compose -f docker-compose.replication.yml logs -f

# Verify setup
./deployment/scripts/verify-replication.sh
```

### Production (Kubernetes)

```bash
# 1. Create namespace
kubectl create namespace database

# 2. Create secrets
kubectl create secret generic postgres-credentials \
  --from-literal=POSTGRES_USER=bankerchanger \
  --from-literal=POSTGRES_PASSWORD='your-secure-password' \
  --from-literal=REPLICATOR_PASSWORD='replicator-password' \
  -n database

# 3. Deploy primary
kubectl apply -f k8s/postgres-primary.yaml -n database

# 4. Wait for primary
kubectl rollout status statefulset/postgres-primary -n database

# 5. Deploy standbys
kubectl apply -f k8s/postgres-standby.yaml -n database

# 6. Deploy monitor
kubectl apply -f k8s/replication-monitor-deployment.yaml -n database

# 7. Verify deployment
kubectl get pods -n database -l app=postgres
```

## Daily Operations

### Health Checks

**Docker**:
```bash
# Check all containers
docker-compose -f docker-compose.replication.yml ps

# Check primary health
docker exec postgres-primary pg_isready -U bankerchanger
docker logs postgres-primary --tail 50

# Check standby replication
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "SELECT client_hostname, state, sync_state, replay_lag FROM pg_stat_replication;"
```

**Kubernetes**:
```bash
# Check pod status
kubectl get pods -n database -l app=postgres

# Check primary health
kubectl exec -it postgres-primary-0 -n database -- \
  psql -U bankerchanger -d bankerchanger -c "SELECT 1;"

# View replication status
kubectl exec -it postgres-primary-0 -n database -- \
  psql -U bankerchanger -d bankerchanger -c \
  "SELECT client_hostname, state, sync_state, replay_lag FROM pg_stat_replication;"

# View monitor logs
kubectl logs -n database -l app=replication-monitor -f
```

### Performance Monitoring

```sql
-- Connect to primary
psql -U bankerchanger -d bankerchanger

-- View replication health
SELECT * FROM replication_lag;

-- Check specific replica
SELECT * FROM replication_lag WHERE client_hostname = 'standby1';

-- View slot status
SELECT * FROM replication_slot_status;

-- Overall health summary
SELECT * FROM get_replication_health();
```

### Replication Lag Analysis

```bash
#!/bin/bash
# Monitor replication lag in real-time

CONTAINER="postgres-primary"  # or pod name in Kubernetes

while true; do
  echo "=== $(date) ==="
  docker exec $CONTAINER psql -U bankerchanger -d bankerchanger -c \
    "SELECT client_hostname, 
            EXTRACT(EPOCH FROM replay_lag)::int AS lag_seconds,
            pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint AS lag_bytes
     FROM pg_stat_replication
     ORDER BY client_hostname;"
  sleep 5
done
```

## Scaling & Adding Replicas

### Add Third Standby (Docker)

```yaml
# Add to docker-compose.replication.yml:

postgres-standby3:
  image: postgres:15-alpine
  container_name: postgres-standby3
  restart: unless-stopped
  depends_on:
    postgres-primary:
      condition: service_healthy
  environment:
    PGUSER: replicator
    PGPASSWORD: ${REPLICATOR_PASSWORD:-replicator}
  volumes:
    - postgres_standby3_data:/var/lib/postgresql/data
    - ./deployment/postgresql/standby-postgresql.conf:/etc/postgresql/postgresql.conf:ro
    - ./deployment/postgresql/pg_hba.conf:/etc/postgresql/pg_hba.conf:ro
  ports:
    - '5435:5432'
  command:
    - bash
    - -c
    - |
      rm -rf /var/lib/postgresql/data/*
      PGPASSWORD='bankerchanger' psql -h postgres-primary -U bankerchanger -d bankerchanger -c \
        "SELECT pg_create_physical_replication_slot('standby_slot_3', false)" 2>/dev/null || true
      pg_basebackup \
        -h postgres-primary \
        -U replicator \
        -D /var/lib/postgresql/data \
        -Fp -Xs -R -v -P -C -S standby_slot_3
      exec postgres -c config_file=/etc/postgresql/postgresql.conf
  healthcheck:
    test:
      - CMD-SHELL
      - pg_isready -U replicator -h localhost
    interval: 10s
    timeout: 5s
    retries: 5
    start_period: 60s
  networks:
    - stellar-network

volumes:
  postgres_standby3_data:
    driver: local
```

```bash
# Start new standby
docker-compose -f docker-compose.replication.yml up -d postgres-standby3

# Verify replication started
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "SELECT * FROM pg_stat_replication WHERE client_hostname LIKE '%standby3%';"
```

### Add Replica to Kubernetes

```bash
# Edit k8s/postgres-standby.yaml and create postgres-standby3 deployment

# Then apply
kubectl apply -f k8s/postgres-standby.yaml -n database

# Monitor status
kubectl get pods -n database -w
```

## Failover Procedures

### Manual Failover (Planned)

Useful for maintenance or controlled switchover:

```bash
# 1. Identify healthy replica for promotion
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "SELECT client_hostname, 
          EXTRACT(EPOCH FROM replay_lag)::int as lag_seconds
   FROM pg_stat_replication
   ORDER BY lag_seconds ASC LIMIT 1;"

# Result: standby1 (assumed)

# 2. Connect to standby1 and promote
docker exec postgres-standby1 psql -U replicator -c \
  "SELECT pg_wal_replay_resume();"

docker exec postgres-standby1 psql -U replicator -c \
  "ALTER SYSTEM SET recovery_target_timeline = 'latest';"

# 3. Restart standby1 to complete promotion
docker restart postgres-standby1

# 4. Verify promotion (should return 'f' for not in recovery)
docker exec postgres-standby1 psql -U bankerchanger -d bankerchanger -c \
  "SELECT pg_is_in_recovery();"

# 5. Update primary_conninfo on remaining standbys
# Edit environment or config to point to new primary

# 6. Restart remaining standbys
docker restart postgres-standby2
```

### Automatic Failover (Emergency)

The monitoring service handles this automatically:

```bash
# Monitor automatic failover
docker logs -f replication-monitor

# Failover is triggered automatically when:
# - Primary connection lost for 60 seconds
# - No healthy replicas available

# Check failover status
curl http://localhost:9090/health | jq .
```

### Post-Failover Recovery

After failover, the old primary can be recovered:

```bash
# 1. Check if old primary recovered
docker exec postgres-primary pg_isready -U bankerchanger

# 2. If recovered but not in recovery mode, force it into standby
docker restart postgres-primary

# 3. Verify it's replicating
docker exec postgres-primary psql -U replicator -c \
  "SELECT pg_is_in_recovery();"  # Should return 't'

# 4. Monitor recovery
docker logs postgres-primary --tail 20
```

## Maintenance Procedures

### Rolling Restart (Zero Downtime)

Restart all nodes without downtime:

```bash
#!/bin/bash
# rolling-restart.sh

# 1. Restart standby2 (least priority)
echo "Restarting standby2..."
docker restart postgres-standby2
sleep 60  # Wait for replication to catch up

# 2. Restart standby1
echo "Restarting standby1..."
docker restart postgres-standby1
sleep 60

# 3. Failover to standby1 (make it new primary)
echo "Promoting standby1 to primary..."
docker exec postgres-standby1 psql -U replicator -c \
  "SELECT pg_wal_replay_resume();"
docker restart postgres-standby1
sleep 10

# 4. Restart old primary (now standby)
echo "Restarting old primary..."
docker restart postgres-primary
sleep 60

# 5. Verify all healthy
echo "Verifying replication..."
docker exec postgres-standby1 psql -U bankerchanger -d bankerchanger -c \
  "SELECT * FROM pg_stat_replication;"

echo "Done!"
```

```bash
chmod +x rolling-restart.sh
./rolling-restart.sh
```

### Configuration Changes

Apply configuration changes without downtime:

```sql
-- Change wal_buffers dynamically
ALTER SYSTEM SET wal_buffers = '32MB';
SELECT pg_reload_conf();

-- For changes requiring restart:
ALTER SYSTEM SET shared_buffers = '512MB';
-- Schedule restart during maintenance window
```

```bash
# Apply changes on all containers by restarting during maintenance
docker-compose -f docker-compose.replication.yml restart postgres-primary
docker-compose -f docker-compose.replication.yml restart postgres-standby1
docker-compose -f docker-compose.replication.yml restart postgres-standby2
```

## Backup & Recovery

### Automated WAL Backup

```bash
#!/bin/bash
# /usr/local/bin/archive-wal.sh (called by PostgreSQL archive_command)

PATH_PART=$1
FILE_PART=$2
BACKUP_DIR="/backups/wal_archives"
S3_BUCKET="s3://your-backup-bucket"

mkdir -p "$BACKUP_DIR"
cp "$PATH_PART" "$BACKUP_DIR/$FILE_PART"

# Upload to S3
if command -v aws &> /dev/null; then
  aws s3 cp "$BACKUP_DIR/$FILE_PART" "$S3_BUCKET/wal/$FILE_PART" --no-progress
  if [ $? -eq 0 ]; then
    rm "$BACKUP_DIR/$FILE_PART"  # Clean up local copy
  fi
fi
```

### Full Backup (From Standby)

Take backups from standby to avoid primary I/O impact:

```bash
# Connect to standby
docker exec postgres-standby1 pg_basebackup \
  -U replicator \
  -D /var/lib/postgresql/data/backup \
  -Ft \  # tar format
  -Pv \  # verbose with progress
  -Z 9  # compression level

# Backup is now in tar format
tar -tzf /var/lib/postgresql/data/backup/base.tar.gz | head -20
```

## Disaster Recovery

### Promote Standby After Primary Failure

If primary is completely lost:

```bash
# 1. On selected standby (e.g., standby1)
docker exec postgres-standby1 psql -U replicator -c \
  "SELECT pg_wal_replay_resume();"

docker exec postgres-standby1 psql -U replicator -c \
  "ALTER SYSTEM SET recovery_target_timeline = 'latest';"

# 2. Restart to complete promotion
docker restart postgres-standby1

# 3. Verify it's now primary
docker exec postgres-standby1 psql -U bankerchanger -d bankerchanger -c \
  "SELECT NOT pg_is_in_recovery() as is_primary;"

# 4. Update application connection string to new primary

# 5. Rebuild lost standbys from new primary
```

### Recover from Data Corruption

```bash
# 1. Stop affected standby
docker stop postgres-standby2

# 2. Remove corrupted data
docker volume rm stellar-fox_postgres_standby2_data

# 3. Restart - will auto-create new volume and perform base backup
docker start postgres-standby2

# 4. Verify recovery
docker logs postgres-standby2 --tail 30
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "SELECT * FROM pg_stat_replication WHERE client_hostname LIKE '%standby2%';"
```

## Monitoring & Alerting

### Key Metrics to Monitor

1. **Replication Lag**: Should be < 1 second
   ```bash
   # Alert if > 60 seconds
   docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
     "SELECT EXTRACT(EPOCH FROM MAX(replay_lag))::int as max_lag_seconds 
      FROM pg_stat_replication;"
   ```

2. **Connection Status**: All replicas should be streaming
   ```bash
   docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
     "SELECT state, COUNT(*) FROM pg_stat_replication GROUP BY state;"
   ```

3. **Slot Status**: Slots should be active
   ```bash
   docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
     "SELECT slot_name, active FROM pg_replication_slots;"
   ```

### Integration with Monitoring Systems

**Prometheus**:
```yaml
scrape_configs:
  - job_name: 'replication-monitor'
    static_configs:
      - targets: ['localhost:9090']
```

**DataDog**:
```yaml
init_config:
  postgres_connect_timeout: 10

instances:
  - host: localhost
    port: 5432
    username: datadog
    password: xxx
    tags:
      - 'replication:primary'
```

## Troubleshooting Guide

### Problem: Replication Not Starting

**Symptoms**:
- `pg_stat_replication` shows no rows
- Standby logs show connection errors

**Solutions**:
```bash
# 1. Check network connectivity
docker exec postgres-standby1 ping postgres-primary

# 2. Check credentials
docker exec postgres-primary psql -U replicator -h localhost -c "SELECT 1;"

# 3. Check replication slots
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "SELECT slot_name, active FROM pg_replication_slots;"

# 4. Restart standby
docker restart postgres-standby1

# 5. Check logs for errors
docker logs postgres-standby1 | grep -i error
```

### Problem: High Replication Lag

**Symptoms**:
- Replication lag > 60 seconds
- Failover cannot occur safely

**Solutions**:
```bash
# 1. Check primary query load
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "SELECT query, calls, mean_time FROM pg_stat_statements 
   ORDER BY mean_time DESC LIMIT 5;"

# 2. Check standby I/O
docker stats postgres-standby1

# 3. Optimize WAL settings
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "ALTER SYSTEM SET wal_writer_delay = '100ms';
   SELECT pg_reload_conf();"

# 4. If lag persists, consider increasing resources
```

### Problem: Failover Takes Too Long

**Symptoms**:
- Failover latency > 5 minutes
- Application experiences extended downtime

**Solutions**:
```bash
# 1. Reduce health check interval
# Edit replication-monitor environment:
FAILOVER_CHECK_INTERVAL_SECONDS=15  # was 30

# 2. Ensure standby is healthy before failure
docker exec postgres-primary psql -U bankerchanger -d bankerchanger -c \
  "SELECT client_hostname, 
          EXTRACT(EPOCH FROM replay_lag)::int as lag_seconds
   FROM pg_stat_replication;"

# 3. Restart monitor to apply changes
docker restart replication-monitor
```

## Performance Tuning

### Optimize for Low Latency

```sql
-- Reduce WAL batching delay
ALTER SYSTEM SET wal_writer_delay = '50ms';

-- Increase WAL flush rate
ALTER SYSTEM SET wal_writer_flush_after = '512kB';

-- Faster standby feedback
ALTER SYSTEM SET wal_receiver_status_interval = '5s';

-- Apply changes
SELECT pg_reload_conf();
```

### Optimize for Throughput

```sql
-- Increase WAL buffers for better batching
ALTER SYSTEM SET wal_buffers = '64MB';

-- Optimize checkpoint
ALTER SYSTEM SET checkpoint_completion_target = 0.95;

-- Increase max wal size
ALTER SYSTEM SET max_wal_size = '4GB';

SELECT pg_reload_conf();
```

## Support & Escalation

**Check Status**:
```bash
./deployment/scripts/check-replication-health.sh
```

**Collect Diagnostics**:
```bash
./deployment/scripts/collect-diagnostics.sh > replication-diagnostics.txt
```

**Contact Support**:
- Include diagnostics file
- Include docker-compose logs
- Specify when issue started
- Describe what changes were made recently
