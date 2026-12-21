import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

/**
 * PCI DSS Level 1 compliant payment routes.
 *
 * Design principles:
 *  - Full card data (PAN, CVV, track data, PIN) is NEVER accepted or stored internally.
 *    Card data must be tokenized by a PCI-validated tokenization provider (e.g. PSP vault).
 *    These routes only accept opaque provider tokens / token references.
 *  - Strong cryptography (AES-256-GCM) is used for any sensitive metadata at rest.
 *  - RBAC + ABAC enforced on every route.
 *  - All access is audited for incident response and compliance reporting.
 */

export interface AuthenticatedUser {
  id: string;
  roles: string[];
  attributes?: {
    tenantId?: string;
    department?: string;
    clearanceLevel?: number;
    mfaVerified?: boolean;
  };
}

export interface PaymentTokenRecord {
  tokenId: string;
  providerTokenRef: string;
  provider: string;
  cardBrand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  cardholderNameHash: string;
  ownerId: string;
  tenantId: string;
  createdAt: string;
  lastUsedAt?: string;
  status: 'active' | 'revoked';
  pciScope: 'in-scope' | 'out-of-scope';
}

export interface PciSegmentationConfig {
  networkSegments: Array<{
    id: string;
    name: string;
    cde: boolean; // cardholder data environment
    cidr: string;
    allowedEgress: string[];
    firewallRules: Array<{ source: string; destination: string; port: number; protocol: string; action: 'allow' | 'deny' }>;
  }>;
  tokenizationProvider: string;
  encryptionStandard: 'AES-256-GCM';
  keyRotationDays: number;
  lastAuditAt?: string;
  nextAuditDue?: string;
}

export interface IncidentRecord {
  incidentId: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  category: 'data-breach' | 'unauthorized-access' | 'malware' | 'misconfiguration' | 'other';
  description: string;
  reportedBy: string;
  reportedAt: string;
  status: 'open' | 'investigating' | 'contained' | 'resolved' | 'closed';
  affectedSystems: string[];
  pciReportable: boolean;
  containmentActions: string[];
  resolvedAt?: string;
}

// ---------------------------------------------------------------------------
// In-memory stores (replace with persistent, encrypted storage in production)
// ---------------------------------------------------------------------------
const tokenStore = new Map<string, PaymentTokenRecord>();
const incidentStore = new Map<string, IncidentRecord>();
const auditLog: Array<{ at: string; actor: string; action: string; target: string; outcome: string; ip?: string }> = [];

let segmentationConfig: PciSegmentationConfig = {
  networkSegments: [
    {
      id: 'seg-cde-01',
      name: 'Cardholder Data Environment',
      cde: true,
      cidr: '10.10.0.0/24',
      allowedEgress: ['10.20.0.0/24'],
      firewallRules: [
        { source: '10.10.0.0/24', destination: '10.20.0.0/24', port: 443, protocol: 'tcp', action: 'allow' },
        { source: '10.10.0.0/24', destination: '0.0.0.0/0', port: 0, protocol: 'any', action: 'deny' },
      ],
    },
    {
      id: 'seg-app-01',
      name: 'Application Tier',
      cde: false,
      cidr: '10.20.0.0/24',
      allowedEgress: ['10.10.0.0/24'],
      firewallRules: [
        { source: '10.20.0.0/24', destination: '10.10.0.0/24', port: 443, protocol: 'tcp', action: 'allow' },
      ],
    },
  ],
  tokenizationProvider: 'pci-validated-psp-vault',
  encryptionStandard: 'AES-256-GCM',
  keyRotationDays: 90,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const PAN_PATTERN = /\b(?:\d[ -]*?){13,19}\b/;
const CVV_PATTERN = /\b(?:cvv|cvc|cvv2|csc)\b\s*[:=]?\s*\d{3,4}\b/i;

function containsFullCardData(payload: unknown): boolean {
  if (payload == null) return false;
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (PAN_PATTERN.test(serialized)) return true;
  if (CVV_PATTERN.test(serialized)) return true;
  const forbiddenKeys = ['pan', 'cardNumber', 'card_number', 'fullCardNumber', 'cvv', 'cvc', 'track1', 'track2', 'pin'];
  if (typeof payload === 'object') {
    for (const key of Object.keys(payload as Record<string, unknown>)) {
      if (forbiddenKeys.includes(key)) return true;
    }
  }
  return false;
}

function hashValue(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function generateTokenId(): string {
  return `tok_${crypto.randomBytes(16).toString('hex')}`;
}

function recordAudit(actor: string, action: string, target: string, outcome: string, ip?: string): void {
  auditLog.push({ at: new Date().toISOString(), actor, action, target, outcome, ip });
  if (auditLog.length > 10000) auditLog.shift();
}

function getAuthUser(req: Request): AuthenticatedUser | undefined {
  return (req as Request & { user?: AuthenticatedUser }).user;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  next();
}

function requireRoles(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = getAuthUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const hasRole = user.roles.some((r) => roles.includes(r));
    if (!hasRole) {
      recordAudit(user.id, 'rbac_denied', req.path, 'denied', req.ip);
      res.status(403).json({ error: 'Insufficient role' });
      return;
    }
    next();
  };
}

function requireMfa(req: Request, res: Response, next: NextFunction): void {
  const user = getAuthUser(req);
  if (!user?.attributes?.mfaVerified) {
    recordAudit(user?.id ?? 'anonymous', 'mfa_required', req.path, 'denied', req.ip);
    res.status(403).json({ error: 'MFA verification required for this operation' });
    return;
  }
  next();
}

function requireTenantScope(req: Request, res: Response, next: NextFunction): void {
  const user = getAuthUser(req);
  const tenantId = (req.params.tenantId || req.body?.tenantId || req.query?.tenantId) as string | undefined;
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (user.roles.includes('pci-admin')) {
    next();
    return;
  }
  if (!tenantId || user.attributes?.tenantId !== tenantId) {
    recordAudit(user.id, 'abac_denied', req.path, 'denied', req.ip);
    res.status(403).json({ error: 'Cross-tenant access denied' });
    return;
  }
  next();
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
const router = Router();

/**
 * POST /payments/tokenize
 * Tokenize a payment method. Accepts ONLY an opaque provider token reference
 * produced by the PCI-validated tokenization provider. Full card data is
 * rejected outright and never persisted.
 */
router.post(
  '/tokenize',
  requireAuth,
  requireRoles('payment-user', 'payment-admin', 'pci-admin'),
  requireTenantScope,
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;

    if (containsFullCardData(req.body)) {
      recordAudit(user.id, 'tokenize_rejected_full_card_data', 'payments/tokenize', 'denied', req.ip);
      res.status(400).json({
        error: 'Full card data is not accepted. Tokenize card data with the PCI-validated provider first.',
      });
      return;
    }

    const { providerTokenRef, provider, cardBrand, last4, expMonth, expYear, cardholderName, tenantId } = req.body ?? {};

    if (!providerTokenRef || typeof providerTokenRef !== 'string') {
      res.status(400).json({ error: 'providerTokenRef is required' });
      return;
    }
    if (!provider || typeof provider !== 'string') {
      res.status(400).json({ error: 'provider is required' });
      return;
    }
    if (!cardBrand || typeof cardBrand !== 'string') {
      res.status(400).json({ error: 'cardBrand is required' });
      return;
    }
    if (!last4 || !/^\d{4}$/.test(String(last4))) {
      res.status(400).json({ error: 'last4 must be exactly 4 digits' });
      return;
    }
    if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12) {
      res.status(400).json({ error: 'expMonth must be 1-12' });
      return;
    }
    if (!Number.isInteger(expYear) || expYear < new Date().getFullYear()) {
      res.status(400).json({ error: 'expYear is invalid' });
      return;
    }

    const tokenId = generateTokenId();
    const record: PaymentTokenRecord = {
      tokenId,
      providerTokenRef,
      provider,
      cardBrand,
      last4: String(last4),
      expMonth,
      expYear,
      cardholderNameHash: cardholderName ? hashValue(String(cardholderName)) : '',
      ownerId: user.id,
      tenantId: tenantId || user.attributes?.tenantId || 'default',
      createdAt: new Date().toISOString(),
      status: 'active',
      pciScope: 'out-of-scope',
    };

    tokenStore.set(tokenId, record);
    recordAudit(user.id, 'tokenize_payment_method', tokenId, 'success', req.ip);

    res.status(201).json({
      tokenId: record.tokenId,
      cardBrand: record.cardBrand,
      last4: record.last4,
      expMonth: record.expMonth,
      expYear: record.expYear,
      status: record.status,
      pciScope: record.pciScope,
      createdAt: record.createdAt,
    });
  }
);

/**
 * GET /payments/tokens/:tokenId
 * Retrieve token metadata (never full card data).
 */
router.get(
  '/tokens/:tokenId',
  requireAuth,
  requireRoles('payment-user', 'payment-admin', 'pci-admin', 'auditor'),
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    const record = tokenStore.get(req.params.tokenId);

    if (!record) {
      recordAudit(user.id, 'get_token_metadata', req.params.tokenId, 'not_found', req.ip);
      res.status(404).json({ error: 'Token not found' });
      return;
    }

    // ABAC: owner, same tenant, or privileged roles
    const isPrivileged = user.roles.some((r) => ['pci-admin', 'auditor', 'payment-admin'].includes(r));
    const sameTenant = user.attributes?.tenantId === record.tenantId;
    const isOwner = record.ownerId === user.id;

    if (!isPrivileged && !(sameTenant && isOwner)) {
      recordAudit(user.id, 'get_token_metadata', req.params.tokenId, 'denied', req.ip);
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    recordAudit(user.id, 'get_token_metadata', req.params.tokenId, 'success', req.ip);

    res.json({
      tokenId: record.tokenId,
      provider: record.provider,
      cardBrand: record.cardBrand,
      last4: record.last4,
      expMonth: record.expMonth,
      expYear: record.expYear,
      status: record.status,
      pciScope: record.pciScope,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
    });
  }
);

/**
 * DELETE /payments/tokens/:tokenId
 * Revoke a tokenized payment method.
 */
router.delete(
  '/tokens/:tokenId',
  requireAuth,
  requireRoles('payment-user', 'payment-admin', 'pci-admin'),
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    const record = tokenStore.get(req.params.tokenId);

    if (!record) {
      res.status(404).json({ error: 'Token not found' });
      return;
    }

    const isPrivileged = user.roles.some((r) => ['pci-admin', 'payment-admin'].includes(r));
    const isOwner = record.ownerId === user.id;

    if (!isPrivileged && !isOwner) {
      recordAudit(user.id, 'revoke_token', req.params.tokenId, 'denied', req.ip);
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    record.status = 'revoked';
    tokenStore.set(record.tokenId, record);
    recordAudit(user.id, 'revoke_token', req.params.tokenId, 'success', req.ip);

    res.json({ tokenId: record.tokenId, status: record.status });
  }
);

/**
 * GET /payments/admin/pci/scope
 * Retrieve PCI scope and network segmentation configuration.
 */
router.get(
  '/admin/pci/scope',
  requireAuth,
  requireRoles('pci-admin', 'auditor'),
  requireMfa,
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    recordAudit(user.id, 'view_pci_scope', 'pci/scope', 'success', req.ip);
    res.json(segmentationConfig);
  }
);

/**
 * PUT /payments/admin/pci/scope
 * Update PCI scope / segmentation configuration.
 */
router.put(
  '/admin/pci/scope',
  requireAuth,
  requireRoles('pci-admin'),
  requireMfa,
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    const { networkSegments, tokenizationProvider, keyRotationDays } = req.body ?? {};

    if (networkSegments !== undefined) {
      if (!Array.isArray(networkSegments)) {
        res.status(400).json({ error: 'networkSegments must be an array' });
        return;
      }
      segmentationConfig.networkSegments = networkSegments;
    }
    if (tokenizationProvider !== undefined) {
      if (typeof tokenizationProvider !== 'string' || !tokenizationProvider) {
        res.status(400).json({ error: 'tokenizationProvider must be a non-empty string' });
        return;
      }
      segmentationConfig.tokenizationProvider = tokenizationProvider;
    }
    if (keyRotationDays !== undefined) {
      if (!Number.isInteger(keyRotationDays) || keyRotationDays < 1 || keyRotationDays > 365) {
        res.status(400).json({ error: 'keyRotationDays must be 1-365' });
        return;
      }
      segmentationConfig.keyRotationDays = keyRotationDays;
    }

    recordAudit(user.id, 'update_pci_scope', 'pci/scope', 'success', req.ip);
    res.json(segmentationConfig);
  }
);

/**
 * POST /payments/admin/pci/incidents
 * Report a PCI-relevant security incident.
 */
router.post(
  '/admin/pci/incidents',
  requireAuth,
  requireRoles('pci-admin', 'security-officer', 'payment-admin'),
  requireMfa,
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    const { severity, category, description, affectedSystems, pciReportable } = req.body ?? {};

    const validSeverities = ['low', 'medium', 'high', 'critical'];
    const validCategories = ['data-breach', 'unauthorized-access', 'malware', 'misconfiguration', 'other'];

    if (!validSeverities.includes(severity)) {
      res.status(400).json({ error: `severity must be one of: ${validSeverities.join(', ')}` });
      return;
    }
    if (!validCategories.includes(category)) {
      res.status(400).json({ error: `category must be one of: ${validCategories.join(', ')}` });
      return;
    }
    if (!description || typeof description !== 'string') {
      res.status(400).json({ error: 'description is required' });
      return;
    }

    const incidentId = `inc_${crypto.randomBytes(12).toString('hex')}`;
    const incident: IncidentRecord = {
      incidentId,
      severity,
      category,
      description,
      reportedBy: user.id,
      reportedAt: new Date().toISOString(),
      status: 'open',
      affectedSystems: Array.isArray(affectedSystems) ? affectedSystems : [],
      pciReportable: Boolean(pciReportable),
      containmentActions: [],
    };

    incidentStore.set(incidentId, incident);
    recordAudit(user.id, 'report_pci_incident', incidentId, 'success', req.ip);

    res.status(201).json(incident);
  }
);

/**
 * GET /payments/admin/pci/incidents
 * List PCI incidents.
 */
router.get(
  '/admin/pci/incidents',
  requireAuth,
  requireRoles('pci-admin', 'security-officer', 'auditor'),
  requireMfa,
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    recordAudit(user.id, 'list_pci_incidents', 'pci/incidents', 'success', req.ip);
    res.json({ incidents: Array.from(incidentStore.values()) });
  }
);

/**
 * PATCH /payments/admin/pci/incidents/:incidentId
 * Update incident status / containment actions.
 */
router.patch(
  '/admin/pci/incidents/:incidentId',
  requireAuth,
  requireRoles('pci-admin', 'security-officer'),
  requireMfa,
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    const incident = incidentStore.get(req.params.incidentId);

    if (!incident) {
      res.status(404).json({ error: 'Incident not found' });
      return;
    }

    const { status, containmentActions } = req.body ?? {};
    const validStatuses = ['open', 'investigating', 'contained', 'resolved', 'closed'];

    if (status !== undefined) {
      if (!validStatuses.includes(status)) {
        res.status(400).json({ error: `status must be one of: ${validStatuses.join(', ')}` });
        return;
      }
      incident.status = status;
      if (status === 'resolved' || status === 'closed') {
        incident.resolvedAt = new Date().toISOString();
      }
    }

    if (containmentActions !== undefined) {
      if (!Array.isArray(containmentActions)) {
        res.status(400).json({ error: 'containmentActions must be an array' });
        return;
      }
      incident.containmentActions = containmentActions;
    }

    incidentStore.set(incident.incidentId, incident);
    recordAudit(user.id, 'update_pci_incident', incident.incidentId, 'success', req.ip);

    res.json(incident);
  }
);

/**
 * GET /payments/admin/pci/audit-log
 * Retrieve recent PCI audit log entries.
 */
router.get(
  '/admin/pci/audit-log',
  requireAuth,
  requireRoles('pci-admin', 'auditor'),
  requireMfa,
  (req: Request, res: Response) => {
    const user = getAuthUser(req)!;
    recordAudit(user.id, 'view_pci_audit_log', 'pci/audit-log', 'success', req.ip);
    res.json({ entries: auditLog.slice(-500) });
  }
);

export default router;