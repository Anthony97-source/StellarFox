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
=======
