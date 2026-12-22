# Performance Monitoring — 60-Second Quick Start

## Start the Stack

```bash
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d
```

## Access Dashboards

```
Observability Dashboard:  http://localhost:3000/observability
Grafana Dashboards:       http://localhost:3003 (admin/admin)
Prometheus Metrics:       http://localhost:9090
Alertmanager:             http://localhost:9093
Backend Metrics:          http://localhost:3001/metrics
```

## Check Performance Now

```bash
# API latency
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(http_request_duration_seconds_bucket%5B5m%5D))' | jq '.data.result[0].value'

# Error rate
curl 'http://localhost:9090/api/v1/query?query=rate(http_requests_total{status_code=~%225..%22}%5B5m%5D)' | jq '.data.result[0].value'

# Memory usage
curl http://localhost:3001/api/observability/health | jq '.memory.usagePercent'

# Bundle size
npm --prefix frontend run build 2>&1 | grep -E "Total|JavaScript"

# Check budgets
node scripts/check-performance-budgets.js
```

## Run Tests

```bash
# Load test
npm --prefix backend run test:load:baseline

# Bundle analysis
npm --prefix frontend run analyze && open frontend/analyze/client.html
```

## Documentation

- Full Guide: `docs/performance-monitoring.md`
- Quick Reference: `docs/PERFORMANCE_QUICK_REFERENCE.md`
- Full Details: `PERFORMANCE_MONITORING.md`
- Setup Notes: `PERFORMANCE_SETUP_SUMMARY.md`

## ✅ Key Baselines

| Metric | Budget | Alert |
|--------|--------|-------|
| API p95 | < 200 ms | > 300 ms |
| API p99 | < 500 ms | > 1000 ms |
| Bundle | < 350 KB | > 400 KB |
| Memory | < 70% | > 85% |

**Ready to monitor!** 🎉
