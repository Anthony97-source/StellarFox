# Performance Monitoring Infrastructure

This guide establishes the performance monitoring and observability infrastructure for StellarFox, tracking API latency, page load times, JavaScript execution, memory usage, bundle sizes, and enforcing performance budgets.

## Overview

The performance monitoring infrastructure consists of:

1. **Backend Metrics** — Prometheus metrics for API latency (p50, p95, p99), database queries, cache operations
2. **Frontend Metrics** — Web Vitals, bundle size tracking, JavaScript execution profiling
3. **System Metrics** — CPU, memory, event loop lag, process metrics
4. **Performance Budgets** — Enforced thresholds for bundle size and API latency
5. **Dashboards** — Real-time Grafana dashboards and observability UI
6. **Alerting** — Automated alerts on performance regressions

## Architecture

### Backend Stack

- **Prometheus** (`prom-client`) — Metric collection and exposition
- **Prometheus Server** — 15-day data retention, scraping metrics every 15s
- **Alertmanager** — Alert grouping, routing, and silencing
- **Grafana** — Visualization and dashboarding

### Frontend Stack

- **Web Vitals** — Core Web Vitals tracking (LCP, FID, CLS)
- **Bundle Analyzer** — `@next/bundle-analyzer` for size tracking
- **Performance Observer API** — Navigation timing, resource timing
- **Custom Hooks** — `usePerformanceMetrics` for real-time monitoring

### Infrastructure

- **Docker Compose** — Full stack with `docker-compose.monitoring.yml`
- **Kubernetes** — Optional K8s deployments for production
- **GitHub Actions** — Performance benchmarking in CI/CD

## Quick Start

### 1. Start the Monitoring Stack

```bash
cd /workspaces/StellarFox

# Start all services (app + monitoring)
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d

# Or start monitoring services against running app
docker compose -f docker-compose.monitoring.yml up -d
```

### 2. Access Dashboards

| Service | URL | Credentials |
|---------|-----|-------------|
| Prometheus | http://localhost:9090 | No auth |
| Alertmanager | http://localhost:9093 | No auth |
| Grafana | http://localhost:3003 | admin / admin |
| Backend Metrics | http://localhost:3001/metrics | Internal only |

### 3. View Performance Metrics

**Backend metrics endpoint:**
```bash
curl http://localhost:3001/metrics | grep -E "http_request_duration|db_query_duration"
```

**Frontend observability page:**
Navigate to http://localhost:3000/observability (when frontend is running)

## Performance Baselines

### API Latency Targets

| Percentile | Target | Alert Threshold |
|------------|--------|-----------------|
| p50 | < 50ms | > 80ms |
| p95 | < 200ms | > 300ms |
| p99 | < 500ms | > 1000ms |

### Database Query Thresholds

| Operation | Target | Alert |
|-----------|--------|-------|
| SELECT | < 10ms | > 50ms |
| INSERT | < 20ms | > 100ms |
| UPDATE | < 20ms | > 100ms |
| DELETE | < 20ms | > 100ms |

### Frontend Performance Budgets

| Metric | Budget | Alert |
|--------|--------|-------|
| Bundle Size | < 350 KB | > 400 KB |
| JavaScript | < 300 KB | > 350 KB |
| CSS | < 50 KB | > 60 KB |
| LCP (Largest Contentful Paint) | < 2.5s | > 3s |
| CLS (Cumulative Layout Shift) | < 0.1 | > 0.15 |
| FID (First Input Delay) | < 100ms | > 150ms |

### Memory Usage

| Component | Target | Alert |
|-----------|--------|-------|
| Node.js Heap | < 300 MB | > 400 MB |
| Memory Usage % | < 70% | > 85% |
| Event Loop Lag | < 100ms | > 200ms |

## Backend Metrics Setup

### Available Metrics

The backend exports comprehensive Prometheus metrics in `src/services/metrics.service.ts`:

#### HTTP Metrics
```
http_request_duration_seconds
  - histogram with buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
  - labels: method, route, status_code

http_requests_total
  - counter with labels: method, route, status_code

http_slow_requests_total
  - counter for requests > SLOW_REQUEST_THRESHOLD_MS (1000ms)
```

#### Database Metrics
```
db_query_duration_seconds
  - histogram with buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5]
  - labels: operation (select, insert, update, delete)

db_slow_queries_total
  - counter for queries > SLOW_QUERY_THRESHOLD_MS (500ms)

db_connection_pool_size
  - gauge tracking current pool size

db_connection_pool_available
  - gauge tracking available connections
```

#### Cache / Redis Metrics
```
cache_hits_total
  - counter with labels: cache_key

cache_misses_total
  - counter with labels: cache_key

redis_operation_duration_seconds
  - histogram with buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5]
```

#### Business Metrics
```
markets_created_total, bets_placed_total, users_registered_total
active_markets, resolved_markets, disputed_markets
contract_invocations_total, contract_invocation_failures_total
```

### How to Query Metrics

Access Prometheus at http://localhost:9090 and use PromQL queries:

#### API Response Time (95th percentile, 5-minute average)
```promql
histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))
```

#### Error Rate (5-minute window)
```promql
rate(http_requests_total{status_code=~"5.."}[5m])
```

#### Database Latency (p99)
```promql
histogram_quantile(0.99, rate(db_query_duration_seconds_bucket[5m]))
```

#### Cache Hit Rate
```promql
rate(cache_hits_total[5m]) / (rate(cache_hits_total[5m]) + rate(cache_misses_total[5m]))
```

#### Memory Usage
```promql
nodejs_heap_size_used_bytes / nodejs_heap_size_total_bytes
```

#### Event Loop Lag (p99)
```promql
histogram_quantile(0.99, rate(nodejs_eventloop_lag_seconds_bucket[5m]))
```

## Frontend Metrics Setup

### Web Vitals Tracking

The frontend hooks in `usePerformanceMetrics` track:

- **Largest Contentful Paint (LCP)** — Time until largest element paints
- **First Input Delay (FID)** — Delay between user input and response
- **Cumulative Layout Shift (CLS)** — Unexpected layout shifts
- **First Byte (TTFB)** — Time to first byte from server
- **DOM Interactive** — Time until DOM is fully parsed

### Bundle Size Tracking

```bash
# Generate bundle analysis
npm --prefix frontend run analyze

# View report
open frontend/analyze/client.html
```

This generates a visual breakdown of:
- Module sizes
- Duplication detection
- Dynamic imports
- Code splitting effectiveness

### Performance Hooks

#### usePerformanceMetrics

Tracks real-time performance metrics with sub-5-second refresh:

```typescript
import { usePerformanceMetrics } from '@/hooks/usePerformanceMetrics';

function MyComponent() {
  const { metrics, loading, error, isRealTime, lastUpdated, refresh } = 
    usePerformanceMetrics({
      refreshInterval: 3000,  // 3s polling
      endpoint: '/api/observability/performance',
      enabled: true,
      streamUrl: '/api/observability/stream', // SSE for real-time
    });

  if (loading) return <div>Loading metrics...</div>;
  if (error) return <div>Error: {error.message}</div>;

  return (
    <div>
      <h2>API Latency (p50): {metrics?.latency.p50}ms</h2>
      <h2>Bundle Size: {metrics?.resources.diskUsage} KB</h2>
      <p>Real-time: {isRealTime ? '✓' : '✗'}</p>
      <button onClick={refresh}>Refresh</button>
    </div>
  );
}
```

### Observability Page

The frontend includes a full observability dashboard at `/observability` with:

- **Operations** — System health, uptime, service status
- **Performance** — Latency (p50/p95/p99), throughput, error rates
- **Business Metrics** — Revenue, conversions, active users
- **Security** — Auth events, threats, anomalies
- **SLO/SLA** — Service level objectives and error budgets
- **Cost** — Infrastructure spend and efficiency

Access: http://localhost:3000/observability

## Performance Budgets

### Enforcing Bundle Size Budget

The Next.js config enforces bundle size budgets in `webpack` configuration. Builds fail if:

- Bundle size exceeds 400 KB
- JavaScript exceeds 350 KB
- CSS exceeds 60 KB

```bash
# This will fail if budget is exceeded
npm --prefix frontend run build
```

### API Latency Budget

The middleware automatically tracks and alerts on slow requests:

```typescript
// In src/middleware/performance.middleware.ts
export const SLOW_REQUEST_THRESHOLD_MS = 1000; // 1 second
export const SLOW_QUERY_THRESHOLD_MS = 500;   // 0.5 seconds
```

Slow requests are:
1. Logged as warnings
2. Tracked in `http_slow_requests_total` counter
3. Retained in traces for investigation

### Monitoring Budgets

#### Check Current Bundle Size
```bash
npm --prefix frontend run build 2>&1 | grep -E "Total|JavaScript|CSS"
```

#### Check API Latency Budget
```bash
# Query Prometheus
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(http_request_duration_seconds_bucket%5B5m%5D))'
```

#### Check Memory Budget
```bash
curl http://localhost:3001/metrics | grep nodejs_heap_size_used_bytes
```

## Alerting Rules

Alerting rules are defined in `monitoring/prometheus/rules/`.

### Critical Alerts

#### HighErrorRate (5min window)
```
Error rate > 1% for 5 minutes
Severity: critical
Action: Page on-call engineer
```

#### HighLatencyP95 (5min window)
```
p95 latency > 300ms for 5 minutes
Severity: warning
Action: Investigate slow endpoints
```

#### HighMemoryUsage
```
Memory > 85% for 10 minutes
Severity: warning
Action: Review memory leaks, scale up
```

#### DatabaseConnectionPoolExhausted
```
Available connections < 2 for 2 minutes
Severity: critical
Action: Scale database, review queries
```

#### HighCPUUsage
```
CPU > 80% for 5 minutes
Severity: warning
Action: Profile CPU, consider scaling
```

#### BundleSizeRegression
```
Bundle size increased > 10% vs previous version
Severity: warning
Action: Review and optimize code
```

### Viewing Alerts

**Prometheus Alerts:**
1. http://localhost:9090/alerts
2. Filter by state: Firing, Pending, Inactive

**Alertmanager Alerts:**
1. http://localhost:9093
2. View grouping, routing, and silences
3. Create silences for maintenance

## Grafana Dashboards

Pre-built dashboards are provisioned automatically in `monitoring/grafana/dashboards/`:

### Available Dashboards

1. **System Health** — Uptime, error rate, service status
2. **API Performance** — Latency percentiles, throughput, slow requests
3. **Database Performance** — Query latency, connection pool, slow queries
4. **Memory & GC** — Heap usage, garbage collection, event loop lag
5. **Business Metrics** — Revenue, conversions, active users
6. **Blockchain & Contracts** — Invocations, fees, failures
7. **Security** — Auth failures, blocked requests, anomalies
8. **Cost Analysis** — Daily spend, service costs, projections

### Creating Custom Dashboards

1. Navigate to Grafana: http://localhost:3003
2. Click "+" → "Dashboard"
3. Click "Add a new panel"
4. Select Prometheus data source
5. Write PromQL queries
6. Configure visualization (Graph, Gauge, Stat, etc.)
7. Set alert thresholds

Example panel: HTTP Request Latency

```promql
# P50
histogram_quantile(0.50, rate(http_request_duration_seconds_bucket[5m]))

# P95
histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))

# P99
histogram_quantile(0.99, rate(http_request_duration_seconds_bucket[5m]))
```

## Load Testing

The backend includes k6 load tests with performance profiling in `tests/load/`:

```bash
# Run baseline profile
npm --prefix backend run test:load:baseline

# Run spike test (sudden traffic spike)
npm --prefix backend run test:load:spike

# Run sustained high load test
npm --prefix backend run test:load:sustained

# Run ramp-up test (gradual load increase)
npm --prefix backend run test:load:ramp-up

# Run chaos test (random failures + latency)
npm --prefix backend run test:load:chaos

# Run forecast accuracy test
npm --prefix backend run test:load:forecast
```

These tests generate detailed reports showing:
- Request latency distributions
- Error rates and types
- Resource utilization
- Throughput
- Bottlenecks

## Performance Regression Detection

### CI/CD Integration

Performance tests run on every push to detect regressions:

```bash
# GitHub Actions workflow: .github/workflows/perf-bench.yml
name: Performance Benchmarks
on: [push, pull_request]

jobs:
  benchmark:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - name: Measure bundle size
        run: npm --prefix frontend run analyze
      - name: Run load tests
        run: npm --prefix backend run test:load:baseline
      - name: Check performance budgets
        run: node scripts/check-performance-budgets.js
```

### Manual Performance Checks

```bash
# Check all performance metrics
npm --prefix frontend run build
npm --prefix frontend run test:unit
npm --prefix backend run test:load

# Compare with baseline
git show HEAD:frontend/.size-snapshot.json > baseline.json
npm --prefix frontend run analyze
# Compare files
```

## Optimization Tips

### Frontend

1. **Code Splitting**
   - Use `dynamic()` for route-based code splitting
   - Lazy load heavy components
   - Monitor chunk sizes

2. **Bundle Optimization**
   - Remove unused dependencies
   - Use `optimizePackageImports` for tree-shaking
   - Minify and compress assets

3. **Image Optimization**
   - Use Next.js Image component
   - Serve in multiple formats (WebP, AVIF)
   - Lazy load below-the-fold images

4. **Caching**
   - Set long TTLs for static assets (1 year)
   - Use service worker for offline support
   - Cache API responses with TanStack Query

### Backend

1. **Database Queries**
   - Add indexes on frequently queried columns
   - Use connection pooling
   - Monitor slow queries

2. **Caching**
   - Cache hot data in Redis
   - Invalidate on updates
   - Monitor cache hit rates

3. **Resource Limits**
   - Set timeout thresholds
   - Limit connection pools
   - Implement circuit breakers

4. **Scaling**
   - Horizontal scaling via load balancer
   - Vertical scaling (more CPU/memory)
   - Database read replicas

## Troubleshooting

### High API Latency

1. Check database query performance
   ```promql
   histogram_quantile(0.95, rate(db_query_duration_seconds_bucket[5m]))
   ```

2. Check slow request log
   ```bash
   docker logs bankerchanger-backend | grep "Slow request"
   ```

3. Profile with node `--inspect`
   ```bash
   node --inspect --prof app.js
   ```

4. Analyze flame graph
   ```bash
   npx clinic flame -- node app.js
   ```

### High Memory Usage

1. Check heap size
   ```promql
   nodejs_heap_size_used_bytes
   ```

2. Generate heap dump
   ```bash
   kill -USR2 <pid>  # Triggers snapshot
   ```

3. Analyze with Chrome DevTools or clinic.js

### High CPU Usage

1. Profile with clinic
   ```bash
   npx clinic doctor -- node app.js
   ```

2. Check event loop lag
   ```promql
   histogram_quantile(0.99, rate(nodejs_eventloop_lag_seconds_bucket[5m]))
   ```

3. Review synchronous code paths

### Bundle Size Regressions

1. Check bundle analysis
   ```bash
   npm --prefix frontend run analyze
   ```

2. Find the culprit package
   ```bash
   # Look at the visual treemap
   open frontend/analyze/client.html
   ```

3. Consider alternatives or dynamic imports

## Maintenance

### Regular Tasks

**Daily**
- Review error rates dashboard
- Check alert summary in Alertmanager
- Monitor active users and business metrics

**Weekly**
- Review Grafana dashboards
- Check performance trends
- Identify optimization opportunities

**Monthly**
- Analyze cost trends
- Review security alerts
- Plan capacity additions
- Update alerting rules

### Backup and Retention

- **Prometheus** — 15 days TSDB retention (configured in `prometheus.yml`)
- **Alertmanager** — In-memory state, ephemeral
- **Grafana** — SQLite database (backed up daily)

### Upgrading Components

```bash
# Update Prometheus image
docker pull prom/prometheus:v2.53.0

# Update Alertmanager image
docker pull prom/alertmanager:v0.27.0

# Update Grafana image
docker pull grafana/grafana:11.1.0

# Restart services
docker compose -f docker-compose.monitoring.yml up -d
```

## References

- [Prometheus Documentation](https://prometheus.io/docs/)
- [Grafana Documentation](https://grafana.com/docs/grafana/)
- [Web Vitals Guide](https://web.dev/vitals/)
- [Next.js Performance](https://nextjs.org/docs/advanced-features/measuring-performance)
- [k6 Load Testing](https://k6.io/docs/)
- [prom-client Documentation](https://github.com/siimon/prom-client)
