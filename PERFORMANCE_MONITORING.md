# Performance Monitoring Infrastructure — StellarFox

Complete performance monitoring and observability infrastructure for tracking API latency, page load times, JavaScript execution, memory usage, bundle sizes, and enforcing performance budgets.

## 🚀 Quick Start

### Start the Full Stack

```bash
# Start app + monitoring services
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d

# Check services are running
docker compose ps
```

### Access Monitoring Tools

| Tool | URL | Purpose |
|------|-----|---------|
| **Observability Dashboard** | http://localhost:3000/observability | Real-time metrics UI |
| **Grafana** | http://localhost:3003 | Visualization & dashboards |
| **Prometheus** | http://localhost:9090 | Metrics database & queries |
| **Alertmanager** | http://localhost:9093 | Alert management |
| **Backend Metrics** | http://localhost:3001/metrics | Prometheus format export |

**Grafana credentials:** `admin` / `admin`

## 📊 Key Metrics Tracked

### API Performance (Backend)

- **HTTP Request Duration** — p50, p95, p99 latency by endpoint
- **Request Throughput** — Requests per second
- **Error Rates** — 4xx/5xx failures by route
- **Slow Requests** — Requests exceeding 1000ms threshold

### Database Performance

- **Query Duration** — p50, p95, p99 by operation (select, insert, update, delete)
- **Slow Queries** — Queries exceeding 500ms threshold
- **Connection Pool** — Active and available connections

### Frontend Performance

- **Bundle Size** — JavaScript, CSS, total size tracking
- **Web Vitals** — LCP, FID, CLS, TTFB
- **Page Load Time** — Navigation timing breakdown
- **JavaScript Execution** — Script parsing and evaluation time

### System Resources

- **CPU Usage** — Process and system CPU %
- **Memory** — Heap usage, RSS, external memory
- **Event Loop Lag** — p50, p95, p99 lag in ms
- **Active Connections** — WebSocket connections, database pools

### Business Metrics

- **Markets** — Created, active, resolved, disputed counts
- **Bets** — Total placed, success rate, payout tracking
- **Users** — Registrations, active users, auth failures
- **Revenue** — Transactions, fees, payouts

## 🎯 Performance Budgets & Baselines

### Frontend Budgets

```
Bundle Size:
  ✓ Total bundle   < 350 KB  (alert at 90%)
  ✓ JavaScript     < 300 KB  (alert at 90%)
  ✓ CSS            < 50 KB   (alert at 90%)

Web Vitals (CWV):
  ✓ LCP (Largest Contentful Paint)      < 2.5s    (alert > 3s)
  ✓ FID (First Input Delay)             < 100ms   (alert > 150ms)
  ✓ CLS (Cumulative Layout Shift)       < 0.1     (alert > 0.15)
```

### Backend Latency Baselines

```
API Latency:
  ✓ p50   < 50ms    (alert > 80ms)
  ✓ p95   < 200ms   (alert > 300ms)
  ✓ p99   < 500ms   (alert > 1000ms)

Database Queries:
  ✓ SELECT  < 10ms  (alert > 50ms)
  ✓ INSERT  < 20ms  (alert > 100ms)
  ✓ UPDATE  < 20ms  (alert > 100ms)
  ✓ DELETE  < 20ms  (alert > 100ms)
```

### System Baselines

```
Memory:
  ✓ Heap usage      < 70%   (alert > 85%)
  ✓ Total memory    < 85%   (alert > 95%)
  ✓ Event loop lag  < 100ms (alert > 200ms)
```

## 📈 Observability Pages & Dashboards

### Frontend Observability Dashboard

Navigate to: **http://localhost:3000/observability**

Provides real-time, real-world-time (<5s refresh) monitoring with six dashboard tabs:

1. **Operations** — System health, uptime, service status
2. **Performance** — API latency (p50/p95/p99), throughput, error rates
3. **Business Metrics** — Revenue, conversions, active users, churn
4. **Security** — Failed logins, blocked requests, MFA coverage
5. **SLO/SLA** — Service level objectives, error budgets, burn rate
6. **Cost** — Daily spend, compute/storage breakdown, savings

Each dashboard includes:
- Real-time metric cards with sparkline trends
- Status indicators (healthy/warning/critical)
- Delta vs. previous period
- Code-split detail panels (lazy loaded)

### Grafana Dashboards

Pre-provisioned dashboards available in Grafana (http://localhost:3003):

- **System Health** — Uptime, service availability, error rates
- **API Performance** — Request latency percentiles, throughput, slow requests
- **Database** — Query latency, connection pool, slow queries
- **Memory & GC** — Heap usage, GC events, event loop lag
- **Business Metrics** — Markets, bets, users, revenue
- **Blockchain** — Smart contract invocations, fees, failures
- **Security** — Auth failures, anomalies, compliance
- **Cost Analysis** — Daily/monthly spend, projections

Create custom dashboards by writing PromQL queries in Prometheus.

## 🔍 Querying Metrics

### Prometheus PromQL Examples

Access Prometheus at: http://localhost:9090

```promql
# API Response Time (p95, 5-minute average)
histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))

# API Response Time by Endpoint
histogram_quantile(0.95, rate(http_request_duration_seconds_bucket{route="/api/markets"}[5m]))

# Error Rate (5-minute window)
rate(http_requests_total{status_code=~"5.."}[5m])

# Error Rate by Endpoint
rate(http_requests_total{route="/api/markets", status_code=~"5.."}[5m])

# Database Query Latency (p99)
histogram_quantile(0.99, rate(db_query_duration_seconds_bucket[5m]))

# Slow Database Queries (exceeding 500ms)
rate(db_slow_queries_total[5m])

# Cache Hit Rate
rate(cache_hits_total[5m]) / (rate(cache_hits_total[5m]) + rate(cache_misses_total[5m]))

# Memory Usage %
nodejs_heap_size_used_bytes / nodejs_heap_size_total_bytes * 100

# CPU Usage
rate(process_cpu_seconds_total[5m])

# Event Loop Lag (p99)
histogram_quantile(0.99, rate(nodejs_eventloop_lag_seconds_bucket[5m]))

# Requests per Second (last 5 minutes)
rate(http_requests_total[5m])

# Top 5 Slowest Endpoints
topk(5, histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m])))
```

### REST API Endpoints

```bash
# Get current performance metrics
curl http://localhost:3001/api/observability/performance

# Export all metrics (Prometheus format)
curl http://localhost:3001/api/observability/metrics

# Get system health status
curl http://localhost:3001/api/observability/health

# Get detailed report for specific metric
curl http://localhost:3001/api/observability/report/GET%20%2Fapi%2Fmarkets
```

## ✅ Performance Budget Validation

### Check Bundle Size Budget

```bash
# Build and analyze
npm --prefix frontend run build
npm --prefix frontend run analyze

# Check against budgets
node scripts/check-performance-budgets.js

# Output:
# ✓ JavaScript: 285 KB / 300 KB
# ✓ CSS: 42 KB / 50 KB
# ✓ Total Bundle: 327 KB / 350 KB
# ✓ All performance budgets met! 🎉
```

### Check API Latency Budget

```bash
# Query Prometheus for p95 latency
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(http_request_duration_seconds_bucket%5B5m%5D))' | jq '.data.result[].value'

# Expected: < 300ms
```

### Check Memory Budget

```bash
# Get current memory usage
curl http://localhost:3001/metrics | grep nodejs_heap_size_used_bytes | grep -v '# '

# Parse and calculate percentage against available
# Alert if > 85% of heap limit
```

## 📊 Load Testing & Benchmarking

### Run Load Tests

```bash
# Baseline profile (steady state)
npm --prefix backend run test:load:baseline

# Spike test (sudden traffic spike)
npm --prefix backend run test:load:spike

# Sustained high load
npm --prefix backend run test:load:sustained

# Gradual ramp-up
npm --prefix backend run test:load:ramp-up

# Chaos test (failures + latency injection)
npm --prefix backend run test:load:chaos
```

Each test generates a detailed report showing:
- Latency distributions (min, avg, p50, p95, p99, max)
- Error rates and types
- Request throughput
- Resource utilization
- Bottlenecks and performance hotspots

### GitHub Actions CI/CD

Performance tests run automatically on every commit via `.github/workflows/perf-bench.yml`:

```bash
# View results in GitHub Actions
# GitHub → Actions → Performance Benchmarks → Latest run
```

## 🚨 Alerting

### Alert Rules

Prometheus alert rules are defined in `monitoring/prometheus/rules/`.

**Critical Alerts:**
- High error rate (> 1% for 5 min)
- High latency p95 (> 300ms for 5 min)
- Database connection pool exhausted
- High memory usage (> 85% for 10 min)
- High CPU usage (> 80% for 5 min)
- Bundle size regression (> 10% increase)

### Viewing Alerts

**Prometheus Alerts:** http://localhost:9090/alerts

**Alertmanager:** http://localhost:9093
- View alert grouping and routing
- Create silences for maintenance
- Review alert history

### Creating Silences

In Alertmanager (http://localhost:9093):
1. Click "Silence" button
2. Enter filter: `alertname="HighErrorRate"`
3. Set duration (e.g., 1 hour)
4. Click "Create"

## 🛠️ Implementation Guide

### For Backend (Node.js/Express)

The middleware is already integrated. To record custom metrics:

```typescript
import { getGlobalCollector } from '@/utils/performance-collector';

// Record custom metric
const collector = getGlobalCollector();
collector.recordLatency('my_operation', 42); // 42ms

// Get summary with trend analysis
const summary = collector.getSummary('my_operation');
console.log(summary.stats.p95); // 95th percentile
```

### For Frontend (Next.js/React)

Track page load and runtime metrics:

```typescript
import { usePerformanceMetrics } from '@/hooks/usePerformanceMetrics';

function MyComponent() {
  const { metrics, isRealTime, refresh } = usePerformanceMetrics({
    refreshInterval: 3000,
    enabled: true,
  });

  return (
    <div>
      <p>API Latency p95: {metrics?.latency.p95}ms</p>
      <p>Bundle Size: {metrics?.resources.diskUsage} KB</p>
      <button onClick={refresh}>Refresh</button>
    </div>
  );
}
```

## 📝 Best Practices

### Monitoring

✅ **Do:**
- Set baselines for key metrics
- Create alerting rules for SLO violations
- Review dashboards during deployments
- Track trends over time
- Correlate metrics (latency + errors + resources)

❌ **Don't:**
- Ignore warnings until they become critical
- Change alert thresholds without investigation
- Silence alerts permanently
- Monitor only during business hours
- Forget to update budgets after optimizations

### Optimization

✅ **Do:**
- Profile before optimizing
- Measure impact of changes
- Test on production-like load
- Iterate on improvements
- Share findings with team

❌ **Don't:**
- Guess at bottlenecks
- Optimize without baselines
- Skip testing
- Over-engineer for edge cases
- Forget about maintenance

## 🔧 Troubleshooting

### No metrics showing up?

```bash
# Check backend is exporting metrics
curl http://localhost:3001/metrics

# Verify Prometheus scraping target
# http://localhost:9090/targets

# Check backend logs
docker logs bankerchanger-backend | grep "metrics"
```

### Alerts not firing?

```bash
# Check alerting rules are loaded
# http://localhost:9090/rules

# Verify thresholds in rules file
cat monitoring/prometheus/rules/bankerchanger.yml

# Check Alertmanager config
cat monitoring/alertmanager/alertmanager.yml
```

### High memory usage?

```bash
# Get memory details
curl http://localhost:3001/api/observability/health

# Generate heap dump
kill -USR2 <backend_pid>

# Analyze with node-inspect
node --inspect --prof app.js
```

### Slow API endpoint?

```bash
# Query latency for specific route
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(http_request_duration_seconds_bucket{route="/api/markets"}[5m]))'

# Check database queries
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(db_query_duration_seconds_bucket[5m]))'

# Review slow request logs
docker logs bankerchanger-backend | grep "Slow request"
```

## 📚 Documentation

- **[Performance Monitoring Guide](docs/performance-monitoring.md)** — Comprehensive setup guide
- **[Observability Guide](docs/observability.md)** — Metrics and observability architecture
- **[Prometheus Docs](https://prometheus.io/docs/)** — PromQL queries and configuration
- **[Grafana Docs](https://grafana.com/docs/grafana/)** — Dashboards and visualization
- **[Web Vitals](https://web.dev/vitals/)** — Core Web Vitals explained
- **[k6 Load Testing](https://k6.io/docs/)** — Load test scripting

## 🆘 Support

For issues or questions:

1. Check the troubleshooting section above
2. Review logs: `docker logs <service>`
3. Check Prometheus targets: http://localhost:9090/targets
4. Review alerting rules: http://localhost:9090/rules
5. Open an issue with detailed reproduction steps

---

**Last Updated:** 2024
**Version:** 1.0.0
