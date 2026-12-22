# Performance Monitoring — Quick Reference

Fast reference for common performance monitoring tasks.

## 🚀 Quick Start (60 seconds)

```bash
# Start monitoring stack
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d

# View observability dashboard
open http://localhost:3000/observability

# View Grafana dashboards
open http://localhost:3003  # admin / admin

# View Prometheus alerts
open http://localhost:9090/alerts
```

## 📊 Check Performance Right Now

| Goal | Command | Expected |
|------|---------|----------|
| **API latency** | `curl -s http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(http_request_duration_seconds_bucket%5B5m%5D)) \| jq` | p95 < 300ms |
| **Error rate** | `curl -s http://localhost:9090/api/v1/query?query=rate(http_requests_total{status_code=~%225..%22}%5B5m%5D) \| jq` | < 0.01 (1%) |
| **Memory usage** | `curl http://localhost:3001/api/observability/health \| jq '.memory.usagePercent'` | < 70% |
| **Bundle size** | `npm --prefix frontend run build 2>&1 \| grep -E "Total\|JavaScript"` | JS < 300KB, Total < 350KB |
| **Database latency** | `curl -s http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(db_query_duration_seconds_bucket%5B5m%5D)) \| jq` | < 50ms |

## 🎯 Performance Budgets

| Metric | Budget | Alert | Check |
|--------|--------|-------|-------|
| Bundle (Total) | 350 KB | 400 KB | `npm --prefix frontend run analyze` |
| JavaScript | 300 KB | 350 KB | `npm --prefix frontend run analyze` |
| CSS | 50 KB | 60 KB | `npm --prefix frontend run analyze` |
| API p50 | 50 ms | 80 ms | Prometheus or `/observability` |
| API p95 | 200 ms | 300 ms | Prometheus or `/observability` |
| API p99 | 500 ms | 1000 ms | Prometheus or `/observability` |
| Memory | 70% | 85% | `/api/observability/health` |

## 🔍 Common PromQL Queries

```promql
# API latency percentiles (5-minute average)
histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))

# Error rate by endpoint
rate(http_requests_total{status_code=~"5.."}[5m]) by (route)

# Slow requests (> 1000ms)
rate(http_slow_requests_total[5m])

# Database query latency
histogram_quantile(0.99, rate(db_query_duration_seconds_bucket[5m])) by (operation)

# Cache hit rate
rate(cache_hits_total[5m]) / (rate(cache_hits_total[5m]) + rate(cache_misses_total[5m]))

# Memory usage percentage
(nodejs_heap_size_used_bytes / nodejs_heap_size_total_bytes) * 100

# Event loop lag p95
histogram_quantile(0.95, rate(nodejs_eventloop_lag_seconds_bucket[5m]))

# Requests per second
rate(http_requests_total[1m])

# Top 5 slowest endpoints
topk(5, histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m])))
```

## 📈 Load Testing

```bash
# Quick baseline
npm --prefix backend run test:load:baseline

# Spike test
npm --prefix backend run test:load:spike

# Sustained load
npm --prefix backend run test:load:sustained

# Chaos (failures + latency)
npm --prefix backend run test:load:chaos
```

## 🛠️ Record Custom Metrics

**Backend (TypeScript):**
```typescript
import { getGlobalCollector } from '@/utils/performance-collector';

const collector = getGlobalCollector();
collector.recordLatency('payment_processing', 234);  // 234ms

// Get stats
const summary = collector.getSummary('payment_processing');
console.log(summary.stats.p95);  // 95th percentile
```

**Frontend (React):**
```typescript
import { usePerformanceMetrics } from '@/hooks/usePerformanceMetrics';

function Dashboard() {
  const { metrics } = usePerformanceMetrics({ refreshInterval: 3000 });
  return <div>p95 latency: {metrics?.latency.p95}ms</div>;
}
```

## 🚨 Check Alerts

```bash
# View all firing alerts
curl http://localhost:9090/api/v1/alerts?state=firing | jq

# View alert rules
curl http://localhost:9090/api/v1/rules | jq '.data.groups[].rules[] | select(.type=="alerting")'
```

## 🔧 Debugging Performance Issues

### High API Latency?
```bash
# 1. Check database queries
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(db_query_duration_seconds_bucket[5m]))' | jq

# 2. Check slow requests log
docker logs bankerchanger-backend | grep "Slow request"

# 3. Check specific endpoint
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(http_request_duration_seconds_bucket{route="/api/markets"}[5m]))' | jq

# 4. Profile with clinic
npx clinic doctor -- npm --prefix backend run dev
```

### High Memory Usage?
```bash
# 1. Check health
curl http://localhost:3001/api/observability/health | jq

# 2. Check heap breakdown
curl http://localhost:3001/metrics | grep nodejs_heap

# 3. Generate heap dump (adjust PID)
kill -USR2 12345

# 4. Find leaks with clinic
npx clinic bubbleprof -- npm --prefix backend run dev
```

### Bundle Size Increased?
```bash
# 1. Generate analysis
npm --prefix frontend run analyze

# 2. Open visual breakdown
open frontend/analyze/client.html

# 3. Find the culprit package
# (look at treemap)

# 4. Consider alternatives or dynamic imports
```

### High CPU Usage?
```bash
# 1. Profile CPU
npx clinic flame -- npm --prefix backend run dev

# 2. Check event loop lag
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.99,rate(nodejs_eventloop_lag_seconds_bucket[5m]))' | jq

# 3. Review synchronous operations
# grep for blocking code patterns
```

## 📊 Dashboards & Views

| View | URL | Purpose |
|------|-----|---------|
| Observability | http://localhost:3000/observability | Real-time metrics UI |
| Grafana | http://localhost:3003 | Dashboards |
| Prometheus | http://localhost:9090 | Query & explore |
| Alerts | http://localhost:9090/alerts | View alert state |
| Alertmanager | http://localhost:9093 | Alert management |
| Targets | http://localhost:9090/targets | Scrape status |
| Rules | http://localhost:9090/rules | Alerting rules |

## 🎨 Customizing Thresholds

**Backend middleware thresholds** (`src/middleware/performance.middleware.ts`):
```typescript
export const SLOW_REQUEST_THRESHOLD_MS = 1000;    // 1 second
export const SLOW_QUERY_THRESHOLD_MS = 500;      // 500ms
```

**Alert rules** (`monitoring/prometheus/rules/bankerchanger.yml`):
```yaml
- alert: HighLatencyP95
  expr: histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m])) > 0.3
  for: 5m
```

**Performance budgets** (`scripts/check-performance-budgets.js`):
```javascript
const BUDGETS = {
  TOTAL_BUNDLE: 350,
  JAVASCRIPT: 300,
  CSS: 50,
};
```

## 🆘 Troubleshooting

**No metrics in Prometheus?**
```bash
# Check backend is running and exporting
curl http://localhost:3001/metrics | head -20

# Check Prometheus is scraping
curl http://localhost:9090/api/v1/targets | jq '.data.activeTargets[0]'
```

**Alerts not firing?**
```bash
# Check if rules loaded
curl http://localhost:9090/api/v1/rules | jq '.data.groups[] | .rules[]' | grep alertname

# Check alert expression manually
curl 'http://localhost:9090/api/v1/query?query=ALERT_EXPRESSION_HERE'
```

**Grafana not showing data?**
```bash
# Check Prometheus data source
# Grafana → Configuration → Data Sources → Prometheus

# Test query in Prometheus first
# http://localhost:9090 → Graph tab
```

## 📝 Useful Commands

```bash
# Full rebuild & analysis
npm --prefix frontend run build && npm --prefix frontend run analyze

# Check all budgets
npm run format && node scripts/check-performance-budgets.js

# Monitor backend in real-time
docker logs -f bankerchanger-backend | grep -E "Slow|error|ERROR"

# Get all Prometheus metrics
curl http://localhost:3001/metrics | grep -v "^#" | head -50

# Export metrics as JSON
curl 'http://localhost:9090/api/v1/query_range?query=METRIC&start=START&end=END&step=60s' | jq
```

## 💡 Pro Tips

1. **Set baselines** before you start optimizing
   ```bash
   npm --prefix frontend run build
   # Save bundle sizes, baseline times
   ```

2. **Use Prometheus directly** for precise queries vs UI averages
   ```bash
   curl 'http://localhost:9090/api/v1/query?query=YOUR_QUERY'
   ```

3. **Correlate metrics** — latency + errors + resources tell the story

4. **Alert on trends**, not just thresholds
   ```promql
   rate(http_slow_requests_total[5m]) > 0.1
   ```

5. **Test before deploying**
   ```bash
   npm --prefix backend run test:load:baseline
   # Compare results with baseline
   ```

## 🔗 Resources

- [Performance Monitoring Guide](performance-monitoring.md) — Full documentation
- [Observability Guide](observability.md) — Metrics architecture
- [Prometheus Docs](https://prometheus.io/docs/) — PromQL reference
- [Grafana Docs](https://grafana.com/docs/) — Dashboarding
- [Web Vitals Guide](https://web.dev/vitals/) — CWV explained
