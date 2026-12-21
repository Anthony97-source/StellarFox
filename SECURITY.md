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
