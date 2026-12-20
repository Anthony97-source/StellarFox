# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.x     | :white_check_mark: |

## Reporting a Vulnerability

We take the security of BANKERCHANGER seriously. If you believe you have found a security vulnerability, please report it to us as described below.

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please report them via email to **security@bankerchanger.app** (or the maintainer's email listed in the repository's commit history).

You should receive a response within 48 hours. If you do not, please follow up to ensure your message was received.

### What to include

- Type of issue (e.g. buffer overflow, SQL injection, cross-site scripting, etc.)
- Full paths of source file(s) related to the manifestation of the issue
- The location of the affected source code (tag/branch/commit or direct URL)
- Any special configuration required to reproduce the issue
- Step-by-step instructions to reproduce the issue
- Proof-of-concept or exploit code (if possible)
- Impact of the issue, including how an attacker might exploit it

### What to expect

- We will acknowledge receipt of your vulnerability report within 48 hours
- We will provide an estimated timeline for a fix and follow-up
- We will notify you when the vulnerability is fixed
- We will publicly acknowledge your responsible disclosure if you wish

## Preferred Languages

We prefer all communications to be in English.

## Policy

We follow the principle of responsible disclosure. We ask that you:

- Give us a reasonable time to fix the issue before disclosing it publicly
- Make a good faith effort to avoid privacy violations, destruction of data, and interruption of our services
- Do not exploit the vulnerability beyond what is necessary to demonstrate the issue
- Do not access or modify user data without explicit consent

## Infrastructure Security Controls

### Kubernetes Cluster Hardening

The cluster is hardened so that a compromised pod is isolated to its own namespace. The following controls are mandatory and verified by the security audit:

- **Network policies**: default-deny ingress and egress in every namespace; explicit allow rules only for required service-to-service traffic, DNS resolution, and egress to approved endpoints. Cross-namespace traffic is denied unless explicitly permitted.
- **Pod security standards**: the `restricted` Pod Security Standard is enforced at namespace level (no privileged containers, no host namespaces, no hostPath mounts, non-root users, read-only root filesystem, dropped capabilities).
- **Fine-grained RBAC**: least-privilege roles scoped to namespaces; no wildcard verbs or resources; no cluster-admin bindings for workloads; human access via short-lived, audited credentials.
- **Secret encryption**: Kubernetes secrets are encrypted at rest with a KMS-backed encryption provider; encryption keys are rotated on a defined schedule.
- **Audit logging**: API server audit logging is enabled with a policy that records metadata and write operations; logs are shipped to a tamper-evident, access-controlled store and retained per policy.
- **Image pull policies**: images must be pulled from trusted registries by digest, with `imagePullPolicy: Always` for mutable tags; unsigned or unscanned images are rejected by admission policy.
- **Resource quotas**: every namespace defines CPU/memory requests, limits, and quotas to prevent noisy-neighbour and resource-exhaustion attacks.
- **Service account security**: `automountServiceAccountToken: false` by default; dedicated service accounts per workload with minimal permissions; no use of the default service account for workloads.

#### Pod Compromise Isolation and Incident Response

1. **Detect**: alert on anomalous pod behaviour (unexpected egress, privilege escalation attempts, secret access, audit policy violations).
2. **Contain**: apply a deny-all network policy to the affected namespace, cordon the node if host compromise is suspected, and revoke the pod's service account token.
3. **Isolate**: confirm the blast radius is limited to the namespace; verify no cross-namespace or node-level access occurred.
4. **Eradicate**: terminate the pod, rotate any secrets it could access, and rebuild from a known-good image digest.
5. **Recover**: restore normal network policy, redeploy, and verify health and audit logs.
6. **Learn**: record timeline, root cause, and control gaps; update policies and audit checks.

#### Security Audit Checklist

- [ ] Default-deny network policies present in all namespaces
- [ ] `restricted` Pod Security Standard enforced cluster-wide
- [ ] No wildcard or cluster-admin RBAC bindings for workloads
- [ ] Secret encryption at rest enabled and keys rotated
- [ ] Audit logging enabled and shipped off-cluster
- [ ] Images pinned by digest and admission policy rejects unscanned images
- [ ] Resource quotas and limits defined for every namespace
- [ ] Service account token automount disabled by default

### CI/CD Pipeline Security Scanning

Security scanning runs at every stage of the pipeline. Total scan time must remain under 10 minutes, and any **high or critical** finding blocks deployment.

| Stage | Scan | Blocking threshold |
| ----- | ---- | ------------------ |
| Pre-commit | Secret scanning | Any detected secret blocks commit/push |
| Build | SAST and SCA (dependency vulnerabilities) | High/critical blocks build |
| Test | DAST against a deployed test environment | High/critical blocks promotion |
| Deploy | Container image scanning and policy validation (signatures, digests, admission rules) | High/critical or policy violation blocks deploy |
| Post-deploy | Runtime monitoring and anomaly detection | Alerts trigger incident response and rollback |

Scan results are retained as build artifacts and reviewed during security audits. Exceptions require documented approval and an expiry date.

### Disaster Recovery Security

- **Backups**: encrypted at rest and in transit; access restricted to the DR role; restore procedures tested in monthly drills.
- **Failover triggers**: automated failover requires authenticated, audited approval or a verified health signal; manual override is logged.
- **DNS and database failover**: credentials for failover automation are stored in the secrets manager and rotated regularly; failover actions are audited.
- **Configuration failover**: configuration is version-controlled and signed; only approved configurations may be promoted to the secondary region.
- **Sync verification**: replication lag and integrity checks are monitored to meet RPO < 15 minutes and RTO < 1 hour; drill results are recorded and must show 100% success.

### Cost Optimization Security Considerations

- **Right-sizing and spot usage**: changes must not weaken security controls (no removal of logging, encryption, or network policy to reduce cost).
- **Reserved instances**: commitments are reviewed to avoid lock-in that prevents patching or migration of vulnerable infrastructure.
- **Storage tier optimization**: archival tiers must preserve encryption, retention, and access controls required by policy.
- **Network reduction**: egress restrictions must not bypass required security monitoring or break audit log shipping.
- **Governance**: cost changes are reviewed for security impact, and SLOs and performance must be maintained or improved.
