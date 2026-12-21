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
## Compliance and Security Controls

This section documents the compliance frameworks and security controls operated by BANKERCHANGER. It is intended for auditors, customers, and contributors.

### GDPR Compliance

BANKERCHANGER supports the data protection rights of data subjects under the EU General Data Protection Regulation (GDPR).

| Control | Description | SLA |
| ------- | ----------- | --- |
| Consent management | Consent is captured per purpose, versioned, and recorded with timestamp and source. Withdrawal is honored for future processing. | Immediate on withdrawal |
| Right of access (data export) | Data subjects can request a machine-readable export of their personal data. Export succeeds for 99%+ of users. | 30 days (target: 7 days) |
| Right to erasure | Personal data is deleted or irreversibly anonymized across primary stores, backups, and derived systems. | Within 30 days of verified request |
| Right to rectification | Inaccurate personal data can be corrected via self-service or verified request. | 30 days (target: 7 days) |
| Data portability | Exports are provided in a structured, commonly used, machine-readable format (JSON/CSV). | 30 days |
| Processing agreements | Data Processing Agreements (DPAs) are in place with all sub-processors before any personal data is shared. | Before onboarding |
| Impact assessments | Data Protection Impact Assessments (DPIAs) are completed for new or changed processing activities involving high risk. | Before go-live |
| Retention policies | Personal data is retained only as long as necessary for the stated purpose or legal obligation, then deleted or anonymized. | Enforced automatically |
| Breach notification | Confirmed personal data breaches are assessed and, where required, notified to the supervisory authority within 72 hours and to affected data subjects without undue delay. | 72 hours |

Data subject requests are logged, tracked to completion, and verified before action is taken.

### PCI DSS Compliance (Payment Data)

BANKERCHANGER targets PCI DSS Level 1 compliance for payment data.

- **Cardholder data minimization**: Full card numbers (PAN), CVV/CVC, and magnetic stripe or chip data are never stored, logged, or transmitted through BANKERCHANGER systems. Only tokenized references and non-sensitive metadata (e.g. last four digits, card brand, expiry) are retained.
- **Tokenization**: Payment credentials are tokenized by a PCI DSS validated payment processor. Internal systems reference tokens only.
- **Network segmentation**: Systems that touch payment flows are isolated in dedicated network segments with least-privilege firewall rules; no direct inbound access from untrusted networks.
- **Strong cryptography**: Data in transit uses TLS 1.2+; data at rest is encrypted with strong, current algorithms and managed keys.
- **Access control**: Access to payment-related systems follows least privilege, unique user IDs, MFA, and periodic access reviews.
- **Vulnerability scanning**: Internal and external vulnerability scans are run at least quarterly and after significant changes, with passing results required for the annual audit.
- **Incident response**: Payment-related incidents follow the incident response plan, including containment, forensics, and notification obligations.
- **Annual compliance audit**: An annual PCI DSS assessment is performed and must pass before the compliance attestation is renewed.

### Security Testing and Vulnerability Scanning

Security testing is continuous and integrated into CI/CD.

| Activity | Tooling / Method | Cadence |
| -------- | ---------------- | ------- |
| SAST (static analysis) | Automated static analysis of source code | Every pull request and push to main |
| DAST (dynamic analysis) | Automated scanning of running application | Weekly and pre-release |
| SCA (software composition analysis) | Dependency and license scanning | Every pull request and daily |
| IaC scanning | Static checks of infrastructure-as-code | Every pull request |
| Container scanning | Image vulnerability scanning before publish | Every build |
| Penetration testing | Independent third-party assessment | Quarterly |
| Secret scanning | Git history and commit scanning for leaked credentials | Every push and scheduled full-history scan |

Findings are recorded in a vulnerability database/tracker with owner, severity, and remediation status.

**Remediation targets:**

- Critical vulnerabilities: fixed within **48 hours** of confirmation.
- High vulnerabilities: fixed within 7 days.
- Medium vulnerabilities: fixed within 30 days.
- Low vulnerabilities: fixed within 90 days.

The goal is zero unpatched critical or high vulnerabilities in production. Exceptions require documented risk acceptance with an expiry date.

### Secret Management and Rotation

- **Centralized secret store**: Secrets (API keys, database credentials, signing keys, tokens) are stored in an encrypted secret management system (e.g. HashiCorp Vault or equivalent), never in source code, configuration files, or build logs.
- **Encrypted storage**: Secrets are encrypted at rest and in transit; the backing store is access-controlled and audited.
- **Role-based access**: Access to secrets is granted by role with least privilege; applications authenticate via workload identity rather than static shared credentials where possible.
- **Rotation automation**: Secrets are rotated automatically on a **quarterly** schedule and immediately upon suspected compromise.
- **Versioning and rollback**: Secret versions are retained to allow controlled rollback during rotation.
- **Audit trail**: All secret reads, writes, and rotations are logged and retained for audit.
- **Leakage detection**: Git scanning runs on every push and on a scheduled full-history scan. Any detected secret is treated as compromised, revoked, and rotated immediately.

**Zero secrets in code** is a hard requirement. Contributors must never commit credentials, tokens, or private keys. Use environment injection or the secret manager instead.
## Enforced Deployment Security Policies

The following controls are enforced automatically in CI/CD. Pull requests and deployments that violate them are blocked.

### Container Image Scanning

Every container image built by the project is scanned before it can be pushed or deployed. The scan covers:

- **Vulnerabilities (CVEs)** in OS packages and language dependencies, matched against an up-to-date vulnerability database
- **Malware** detection across image layers
- **Configuration compliance** (e.g. running as non-root, no privileged mode, no embedded secrets, minimal exposed ports)
- **Base image analysis** (outdated or end-of-life base images, unpinned tags, use of `latest`)

Requirements:

- Scans run on every build in CI/CD; a failing scan blocks the image from being published or deployed.
- Each image must complete scanning within a **5-minute budget**. Images that exceed the budget are treated as failed and must be optimized or split.
- **Zero high or critical vulnerabilities** may be deployed to any environment. Medium and low findings are tracked and remediated on a risk-based schedule.
- Scan results are attached to the build and retained for audit.

#### Exception process

Exceptions to the zero high/critical rule are rare and require:

1. A written justification explaining why the finding is not exploitable in our context (e.g. vulnerable code path unreachable, compensating control in place).
2. Approval from a security maintainer, recorded in the pull request or issue tracker.
3. A linked remediation ticket with an owner and a target date (default: 30 days).
4. An expiry date on the exception; expired exceptions re-block deployment automatically.

Exceptions are never granted for malware findings.

### Infrastructure as Code (IaC) Validation

All Terraform and Kubernetes manifests are validated before merge and before apply:

- **Terraform plan review** — plans are generated in CI and reviewed as policy-as-code; unreviewed or drifted plans cannot be applied.
- **Policy-as-code rules** — resource compliance and security validation (encryption at rest and in transit, least-privilege IAM, no public storage buckets, required labels/tags, network segmentation) are evaluated against every plan and manifest.
- **Cost estimation** — estimated cost impact is posted on the pull request; changes exceeding the configured threshold require maintainer approval.
- **Drift detection** — scheduled runs compare live infrastructure against the declared state and raise an alert (and a blocking issue) when drift is detected.

Policy violations are caught before deployment; a violating change cannot be merged or applied.

### Blue-Green and Canary Rollback Guarantees

- **Zero downtime** — releases use blue-green or canary deployment so that the previous version keeps serving traffic until the new version is verified.
- **Rollback in under 1 minute** — traffic can be shifted back to the previous version within one minute of a detected regression.
- **Error-budget-aware canary promotion** — canary promotion is gated on the service's error budget and health signals (error rate, latency, saturation). If the canary consumes the remaining error budget or breaches thresholds, promotion halts and the release is rolled back automatically.
