import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { v4 as uuidv4 } from 'uuid';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ConsentType =
  | 'marketing'
  | 'analytics'
  | 'functional'
  | 'personalization'
  | 'third_party_sharing';

export type ConsentStatus = 'granted' | 'withdrawn' | 'pending';

export interface ConsentRecord {
  id: string;
  userId: string;
  type: ConsentType;
  status: ConsentStatus;
  version: string;
  grantedAt: string | null;
  withdrawnAt: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  updatedAt: string;
}

export type RequestStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export interface DataSubjectRequest {
  id: string;
  userId: string;
  type: 'access' | 'erasure' | 'rectification' | 'portability';
  status: RequestStatus;
  details: Record<string, unknown>;
  dueAt: string;
  completedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProcessingAgreement {
  id: string;
  processorName: string;
  processorContact: string;
  purpose: string;
  dataCategories: string[];
  retentionPeriod: string;
  signedAt: string | null;
  expiresAt: string | null;
  status: 'draft' | 'active' | 'expired' | 'terminated';
  createdAt: string;
  updatedAt: string;
}

export interface DataProtectionImpactAssessment {
  id: string;
  title: string;
  description: string;
  processingActivity: string;
  riskLevel: 'low' | 'medium' | 'high';
  mitigations: string[];
  status: 'draft' | 'in_review' | 'approved' | 'rejected';
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RetentionPolicy {
  id: string;
  dataCategory: string;
  retentionDays: number;
  legalBasis: string;
  autoDelete: boolean;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface BreachNotification {
  id: string;
  title: string;
  description: string;
  discoveredAt: string;
  occurredAt: string | null;
  affectedUsersCount: number;
  dataCategories: string[];
  severity: 'low' | 'medium' | 'high' | 'critical';
  containmentMeasures: string[];
  notifiedAuthorityAt: string | null;
  notifiedUsersAt: string | null;
  status: 'open' | 'contained' | 'resolved';
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// In-memory stores (replace with persistent repositories in production)
// ---------------------------------------------------------------------------

const consents = new Map<string, ConsentRecord>();
const dataSubjectRequests = new Map<string, DataSubjectRequest>();
const processingAgreements = new Map<string, ProcessingAgreement>();
const dpias = new Map<string, DataProtectionImpactAssessment>();
const retentionPolicies = new Map<string, RetentionPolicy>();
const breachNotifications = new Map<string, BreachNotification>();
const auditLogs: AuditLogEntry[] = [];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ERASURE_DEADLINE_DAYS = 30;
const ACCESS_DEADLINE_DAYS = 30;
const PORTABILITY_DEADLINE_DAYS = 30;
const RECTIFICATION_DEADLINE_DAYS = 30;

function nowIso(): string {
  return new Date().toISOString();
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

function getClientIp(req: Request): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip ?? null;
}

function getUserAgent(req: Request): string | null {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' ? ua : null;
}

interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    role: string;
    email?: string;
  };
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authReq = req as AuthenticatedRequest;
  if (!authReq.user || !authReq.user.id) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  next();
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const authReq = req as AuthenticatedRequest;
  if (!authReq.user || !authReq.user.id) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (authReq.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin privileges required' });
    return;
  }
  next();
}

function recordAudit(
  req: Request,
  action: string,
  resourceType: string,
  resourceId: string | null,
  metadata: Record<string, unknown> = {}
): void {
  const authReq = req as AuthenticatedRequest;
  auditLogs.push({
    id: uuidv4(),
    actorId: authReq.user?.id ?? 'anonymous',
    actorRole: authReq.user?.role ?? 'anonymous',
    action,
    resourceType,
    resourceId,
    metadata,
    ipAddress: getClientIp(req),
    createdAt: nowIso(),
  });
}

function isValidConsentType(value: unknown): value is ConsentType {
  return (
    value === 'marketing' ||
    value === 'analytics' ||
    value === 'functional' ||
    value === 'personalization' ||
    value === 'third_party_sharing'
  );
}

function isValidConsentStatus(value: unknown): value is ConsentStatus {
  return value === 'granted' || value === 'withdrawn' || value === 'pending';
}

// ---------------------------------------------------------------------------
// Rate limiters
// ---------------------------------------------------------------------------

const complianceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many compliance requests, please try again later' },
});

const exportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many data export requests, please try again later' },
});

const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many admin compliance requests, please try again later' },
});

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const router = Router();

// ===========================================================================
// CONSENT MANAGEMENT (authenticated user)
// ===========================================================================

router.get(
  '/consents',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const userConsents = Array.from(consents.values()).filter(
      (c) => c.userId === userId
    );
    recordAudit(req, 'consent.list', 'consent', null, {
      count: userConsents.length,
    });
    res.json({ consents: userConsents });
  }
);

router.post(
  '/consents',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const { type, status, version } = req.body ?? {};

    if (!isValidConsentType(type)) {
      res.status(400).json({ error: 'Invalid consent type' });
      return;
    }
    if (status !== undefined && !isValidConsentStatus(status)) {
      res.status(400).json({ error: 'Invalid consent status' });
      return;
    }

    const effectiveStatus: ConsentStatus = status ?? 'granted';
    const timestamp = nowIso();

    const existing = Array.from(consents.values()).find(
      (c) => c.userId === userId && c.type === type
    );

    if (existing) {
      existing.status = effectiveStatus;
      existing.version = typeof version === 'string' ? version : existing.version;
      existing.grantedAt =
        effectiveStatus === 'granted' ? timestamp : existing.grantedAt;
      existing.withdrawnAt =
        effectiveStatus === 'withdrawn' ? timestamp : null;
      existing.ipAddress = getClientIp(req);
      existing.userAgent = getUserAgent(req);
      existing.updatedAt = timestamp;

      recordAudit(req, 'consent.update', 'consent', existing.id, {
        type,
        status: effectiveStatus,
      });
      res.json({ consent: existing });
      return;
    }

    const record: ConsentRecord = {
      id: uuidv4(),
      userId,
      type,
      status: effectiveStatus,
      version: typeof version === 'string' ? version : '1.0',
      grantedAt: effectiveStatus === 'granted' ? timestamp : null,
      withdrawnAt: effectiveStatus === 'withdrawn' ? timestamp : null,
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    consents.set(record.id, record);

    recordAudit(req, 'consent.create', 'consent', record.id, {
      type,
      status: effectiveStatus,
    });
    res.status(201).json({ consent: record });
  }
);

router.delete(
  '/consents/:type',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const { type } = req.params;

    if (!isValidConsentType(type)) {
      res.status(400).json({ error: 'Invalid consent type' });
      return;
    }

    const existing = Array.from(consents.values()).find(
      (c) => c.userId === userId && c.type === type
    );
    if (!existing) {
      res.status(404).json({ error: 'Consent record not found' });
      return;
    }

    const timestamp = nowIso();
    existing.status = 'withdrawn';
    existing.withdrawnAt = timestamp;
    existing.updatedAt = timestamp;

    recordAudit(req, 'consent.withdraw', 'consent', existing.id, { type });
    res.json({ consent: existing });
  }
);

// ===========================================================================
// RIGHT TO ACCESS / DATA EXPORT (authenticated user)
// ===========================================================================

router.get(
  '/data/export',
  exportLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;

    const userConsents = Array.from(consents.values()).filter(
      (c) => c.userId === userId
    );
    const userRequests = Array.from(dataSubjectRequests.values()).filter(
      (r) => r.userId === userId
    );

    const exportPayload = {
      exportedAt: nowIso(),
      format: 'json',
      subject: {
        id: userId,
        email: authReq.user!.email ?? null,
      },
      data: {
        consents: userConsents,
        dataSubjectRequests: userRequests,
      },
      metadata: {
        schemaVersion: '1.0',
        generatedBy: 'gdpr-compliance-framework',
      },
    };

    recordAudit(req, 'data.export', 'data_export', userId, {
      consentCount: userConsents.length,
      requestCount: userRequests.length,
    });

    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="data-export-${userId}.json"`
    );
    res.json(exportPayload);
  }
);

router.post(
  '/data/access-requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const timestamp = nowIso();

    const request: DataSubjectRequest = {
      id: uuidv4(),
      userId,
      type: 'access',
      status: 'pending',
      details: req.body?.details ?? {},
      dueAt: addDaysIso(ACCESS_DEADLINE_DAYS),
      completedAt: null,
      rejectionReason: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    dataSubjectRequests.set(request.id, request);

    recordAudit(req, 'data.access_request.create', 'data_subject_request', request.id);
    res.status(201).json({ request });
  }
);

// ===========================================================================
// RIGHT TO ERASURE (authenticated user)
// ===========================================================================

router.post(
  '/data/erasure-requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const timestamp = nowIso();

    const existingOpen = Array.from(dataSubjectRequests.values()).find(
      (r) =>
        r.userId === userId &&
        r.type === 'erasure' &&
        (r.status === 'pending' || r.status === 'in_progress')
    );
    if (existingOpen) {
      res.status(409).json({
        error: 'An erasure request is already in progress',
        request: existingOpen,
      });
      return;
    }

    const request: DataSubjectRequest = {
      id: uuidv4(),
      userId,
      type: 'erasure',
      status: 'pending',
      details: req.body?.details ?? {},
      dueAt: addDaysIso(ERASURE_DEADLINE_DAYS),
      completedAt: null,
      rejectionReason: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    dataSubjectRequests.set(request.id, request);

    recordAudit(req, 'data.erasure_request.create', 'data_subject_request', request.id);
    res.status(201).json({
      request,
      message: 'Erasure request received. Processing will complete within 30 days.',
    });
  }
);

router.get(
  '/data/erasure-requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const requests = Array.from(dataSubjectRequests.values()).filter(
      (r) => r.userId === userId && r.type === 'erasure'
    );
    recordAudit(req, 'data.erasure_request.list', 'data_subject_request', null, {
      count: requests.length,
    });
    res.json({ requests });
  }
);

// ===========================================================================
// RIGHT TO RECTIFICATION (authenticated user)
// ===========================================================================

router.post(
  '/data/rectification-requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const { field, currentValue, correctedValue, reason } = req.body ?? {};

    if (typeof field !== 'string' || field.trim().length === 0) {
      res.status(400).json({ error: 'Field to rectify is required' });
      return;
    }
    if (correctedValue === undefined) {
      res.status(400).json({ error: 'Corrected value is required' });
      return;
    }

    const timestamp = nowIso();
    const request: DataSubjectRequest = {
      id: uuidv4(),
      userId,
      type: 'rectification',
      status: 'pending',
      details: {
        field,
        currentValue: currentValue ?? null,
        correctedValue,
        reason: typeof reason === 'string' ? reason : null,
      },
      dueAt: addDaysIso(RECTIFICATION_DEADLINE_DAYS),
      completedAt: null,
      rejectionReason: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    dataSubjectRequests.set(request.id, request);

    recordAudit(req, 'data.rectification_request.create', 'data_subject_request', request.id, {
      field,
    });
    res.status(201).json({ request });
  }
);

router.get(
  '/data/rectification-requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const requests = Array.from(dataSubjectRequests.values()).filter(
      (r) => r.userId === userId && r.type === 'rectification'
    );
    recordAudit(req, 'data.rectification_request.list', 'data_subject_request', null, {
      count: requests.length,
    });
    res.json({ requests });
  }
);

// ===========================================================================
// RIGHT TO DATA PORTABILITY (authenticated user)
// ===========================================================================

router.post(
  '/data/portability-requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const format = req.body?.format === 'csv' ? 'csv' : 'json';
    const timestamp = nowIso();

    const request: DataSubjectRequest = {
      id: uuidv4(),
      userId,
      type: 'portability',
      status: 'pending',
      details: { format },
      dueAt: addDaysIso(PORTABILITY_DEADLINE_DAYS),
      completedAt: null,
      rejectionReason: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    dataSubjectRequests.set(request.id, request);

    recordAudit(req, 'data.portability_request.create', 'data_subject_request', request.id, {
      format,
    });
    res.status(201).json({ request });
  }
);

router.get(
  '/data/portability-requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const requests = Array.from(dataSubjectRequests.values()).filter(
      (r) => r.userId === userId && r.type === 'portability'
    );
    recordAudit(req, 'data.portability_request.list', 'data_subject_request', null, {
      count: requests.length,
    });
    res.json({ requests });
  }
);

router.get(
  '/data/portability-requests/:id/download',
  exportLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const request = dataSubjectRequests.get(req.params.id);

    if (!request || request.userId !== userId || request.type !== 'portability') {
      res.status(404).json({ error: 'Portability request not found' });
      return;
    }
    if (request.status !== 'completed') {
      res.status(409).json({ error: 'Portability request is not yet completed' });
      return;
    }

    const userConsents = Array.from(consents.values()).filter(
      (c) => c.userId === userId
    );
    const format = (request.details.format as string) || 'json';

    recordAudit(req, 'data.portability.download', 'data_subject_request', request.id, {
      format,
    });

    if (format === 'csv') {
      const header = 'id,type,status,version,grantedAt,withdrawnAt,updatedAt';
      const rows = userConsents.map((c) =>
        [
          c.id,
          c.type,
          c.status,
          c.version,
          c.grantedAt ?? '',
          c.withdrawnAt ?? '',
          c.updatedAt,
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(',')
      );
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="portability-${userId}.csv"`
      );
      res.send([header, ...rows].join('\n'));
      return;
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="portability-${userId}.json"`
    );
    res.json({
      exportedAt: nowIso(),
      format: 'json',
      subject: { id: userId },
      data: { consents: userConsents },
    });
  }
);

// ===========================================================================
// USER'S OWN REQUESTS OVERVIEW
// ===========================================================================

router.get(
  '/data/requests',
  complianceLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user!.id;
    const requests = Array.from(dataSubjectRequests.values()).filter(
      (r) => r.userId === userId
    );
    recordAudit(req, 'data.requests.list', 'data_subject_request', null, {
      count: requests.length,
    });
    res.json({ requests });
  }
);

// ===========================================================================
// ADMIN: DATA SUBJECT REQUEST MANAGEMENT
// ===========================================================================

router.get(
  '/admin/data-requests',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const { status, type } = req.query;
    let requests = Array.from(dataSubjectRequests.values());
    if (typeof status === 'string') {
      requests = requests.filter((r) => r.status === status);
    }
    if (typeof type === 'string') {
      requests = requests.filter((r) => r.type === type);
    }
    recordAudit(req, 'admin.data_requests.list', 'data_subject_request', null, {
      count: requests.length,
      status: status ?? null,
      type: type ?? null,
    });
    res.json({ requests });
  }
);

router.patch(
  '/admin/data-requests/:id',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const request = dataSubjectRequests.get(req.params.id);
    if (!request) {
      res.status(404).json({ error: 'Data subject request not found' });
      return;
    }

    const { status, rejectionReason } = req.body ?? {};
    const allowed: RequestStatus[] = [
      'pending',
      'in_progress',
      'completed',
      'rejected',
      'cancelled',
    ];
    if (status !== undefined && !allowed.includes(status)) {
      res.status(400).json({ error: 'Invalid request status' });
      return;
    }

    const timestamp = nowIso();
    if (status !== undefined) {
      request.status = status;
      if (status === 'completed') {
        request.completedAt = timestamp;
      }
      if (status === 'rejected') {
        request.rejectionReason =
          typeof rejectionReason === 'string' ? rejectionReason : 'Rejected';
      }
    }
    request.updatedAt = timestamp;

    recordAudit(req, 'admin.data_request.update', 'data_subject_request', request.id, {
      status: request.status,
    });
    res.json({ request });
  }
);

// ===========================================================================
// ADMIN: PROCESSING AGREEMENTS (Article 28)
// ===========================================================================

router.get(
  '/admin/processing-agreements',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const agreements = Array.from(processingAgreements.values());
    recordAudit(req, 'admin.processing_agreements.list', 'processing_agreement', null, {
      count: agreements.length,
    });
    res.json({ agreements });
  }
);

router.post(
  '/admin/processing-agreements',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const {
      processorName,
      processorContact,
      purpose,
      dataCategories,
      retentionPeriod,
      signedAt,
      expiresAt,
    } = req.body ?? {};

    if (typeof processorName !== 'string' || processorName.trim().length === 0) {
      res.status(400).json({ error: 'processorName is required' });
      return;
    }
    if (typeof purpose !== 'string' || purpose.trim().length === 0) {
      res.status(400).json({ error: 'purpose is required' });
      return;
    }

    const timestamp = nowIso();
    const agreement: ProcessingAgreement = {
      id: uuidv4(),
      processorName,
      processorContact: typeof processorContact === 'string' ? processorContact : '',
      purpose,
      dataCategories: Array.isArray(dataCategories)
        ? dataCategories.filter((c): c is string => typeof c === 'string')
        : [],
      retentionPeriod: typeof retentionPeriod === 'string' ? retentionPeriod : '',
      signedAt: typeof signedAt === 'string' ? signedAt : null,
      expiresAt: typeof expiresAt === 'string' ? expiresAt : null,
      status: signedAt ? 'active' : 'draft',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    processingAgreements.set(agreement.id, agreement);

    recordAudit(req, 'admin.processing_agreement.create', 'processing_agreement', agreement.id, {
      processorName,
    });
    res.status(201).json({ agreement });
  }
);

router.patch(
  '/admin/processing-agreements/:id',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const agreement = processingAgreements.get(req.params.id);
    if (!agreement) {
      res.status(404).json({ error: 'Processing agreement not found' });
      return;
    }

    const { status, signedAt, expiresAt, retentionPeriod } = req.body ?? {};
    const allowedStatuses = ['draft', 'active', 'expired', 'terminated'];
    if (status !== undefined && !allowedStatuses.includes(status)) {
      res.status(400).json({ error: 'Invalid agreement status' });
      return;
    }

    if (status !== undefined) agreement.status = status;
    if (typeof signedAt === 'string') agreement.signedAt = signedAt;
    if (typeof expiresAt === 'string') agreement.expiresAt = expiresAt;
    if (typeof retentionPeriod === 'string') agreement.retentionPeriod = retentionPeriod;
    agreement.updatedAt = nowIso();

    recordAudit(req, 'admin.processing_agreement.update', 'processing_agreement', agreement.id, {
      status: agreement.status,
    });
    res.json({ agreement });
  }
);

// ===========================================================================
// ADMIN: DATA PROTECTION IMPACT ASSESSMENTS (Article 35)
// ===========================================================================

router.get(
  '/admin/dpias',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const assessments = Array.from(dpias.values());
    recordAudit(req, 'admin.dpia.list', 'dpia', null, { count: assessments.length });
    res.json({ dpias: assessments });
  }
);

router.post(
  '/admin/dpias',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const { title, description, processingActivity, riskLevel, mitigations } =
      req.body ?? {};

    if (typeof title !== 'string' || title.trim().length === 0) {
      res.status(400).json({ error: 'title is required' });
      return;
    }
    if (typeof processingActivity !== 'string' || processingActivity.trim().length === 0) {
      res.status(400).json({ error: 'processingActivity is required' });
      return;
    }
    const allowedRisk = ['low', 'medium', 'high'];
    if (riskLevel !== undefined && !allowedRisk.includes(riskLevel)) {
      res.status(400).json({ error: 'Invalid risk level' });
      return;
    }

    const timestamp = nowIso();
    const dpia: DataProtectionImpactAssessment = {
      id: uuidv4(),
      title,
      description: typeof description === 'string' ? description : '',
      processingActivity,
      riskLevel: riskLevel ?? 'medium',
      mitigations: Array.isArray(mitigations)
        ? mitigations.filter((m): m is string => typeof m === 'string')
        : [],
      status: 'draft',
      reviewedBy: null,
      reviewedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    dpias.set(dpia.id, dpia);

    recordAudit(req, 'admin.dpia.create', 'dpia', dpia.id, { title });
    res.status(201).json({ dpia });
  }
);

router.patch(
  '/admin/dpias/:id',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const dpia = dpias.get(req.params.id);
    if (!dpia) {
      res.status(404).json({ error: 'DPIA not found' });
      return;
    }

    const { status, riskLevel, mitigations } = req.body ?? {};
    const allowedStatuses = ['draft', 'in_review', 'approved', 'rejected'];
    if (status !== undefined && !allowedStatuses.includes(status)) {
      res.status(400).json({ error: 'Invalid DPIA status' });
      return;
    }
    const allowedRisk = ['low', 'medium', 'high'];
    if (riskLevel !== undefined && !allowedRisk.includes(riskLevel)) {
      res.status(400).json({ error: 'Invalid risk level' });
      return;
    }

    if (status !== undefined) {
      dpia.status = status;
      if (status === 'approved' || status === 'rejected') {
        dpia.reviewedBy = authReq.user!.id;
        dpia.reviewedAt = nowIso();
      }
    }
    if (riskLevel !== undefined) dpia.riskLevel = riskLevel;
    if (Array.isArray(mitigations)) {
      dpia.mitigations = mitigations.filter((m): m is string => typeof m === 'string');
    }
    dpia.updatedAt = nowIso();

    recordAudit(req, 'admin.dpia.update', 'dpia', dpia.id, { status: dpia.status });
    res.json({ dpia });
  }
);

// ===========================================================================
// ADMIN: RETENTION POLICIES (Article 5(1)(e))
// ===========================================================================

router.get(
  '/admin/retention-policies',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const policies = Array.from(retentionPolicies.values());
    recordAudit(req, 'admin.retention_policies.list', 'retention_policy', null, {
      count: policies.length,
    });
    res.json({ policies });
  }
);

router.post(
  '/admin/retention-policies',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const { dataCategory, retentionDays, legalBasis, autoDelete, description } =
      req.body ?? {};

    if (typeof dataCategory !== 'string' || dataCategory.trim().length === 0) {
      res.status(400).json({ error: 'dataCategory is required' });
      return;
    }
    if (typeof retentionDays !== 'number' || !Number.isFinite(retentionDays) || retentionDays <= 0) {
      res.status(400).json({ error: 'retentionDays must be a positive number' });
      return;
    }
    if (typeof legalBasis !== 'string' || legalBasis.trim().length === 0) {
      res.status(400).json({ error: 'legalBasis is required' });
      return;
    }

    const timestamp = nowIso();
    const policy: RetentionPolicy = {
      id: uuidv4(),
      dataCategory,
      retentionDays,
      legalBasis,
      autoDelete: Boolean(autoDelete),
      description: typeof description === 'string' ? description : '',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    retentionPolicies.set(policy.id, policy);

    recordAudit(req, 'admin.retention_policy.create', 'retention_policy', policy.id, {
      dataCategory,
      retentionDays,
    });
    res.status(201).json({ policy });
  }
);

router.patch(
  '/admin/retention-policies/:id',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const policy = retentionPolicies.get(req.params.id);
    if (!policy) {
      res.status(404).json({ error: 'Retention policy not found' });
      return;
    }

    const { retentionDays, legalBasis, autoDelete, description } = req.body ?? {};
    if (
      retentionDays !== undefined &&
      (typeof retentionDays !== 'number' || !Number.isFinite(retentionDays) || retentionDays <= 0)
    ) {
      res.status(400).json({ error: 'retentionDays must be a positive number' });
      return;
    }

    if (retentionDays !== undefined) policy.retentionDays = retentionDays;
    if (typeof legalBasis === 'string') policy.legalBasis = legalBasis;
    if (autoDelete !== undefined) policy.autoDelete = Boolean(autoDelete);
    if (typeof description === 'string') policy.description = description;
    policy.updatedAt = nowIso();

    recordAudit(req, 'admin.retention_policy.update', 'retention_policy', policy.id);
    res.json({ policy });
  }
);

router.delete(
  '/admin/retention-policies/:id',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const policy = retentionPolicies.get(req.params.id);
    if (!policy) {
      res.status(404).json({ error: 'Retention policy not found' });
      return;
    }
    retentionPolicies.delete(policy.id);
    recordAudit(req, 'admin.retention_policy.delete', 'retention_policy', policy.id);
    res.json({ deleted: true });
  }
);

// ===========================================================================
// ADMIN: BREACH NOTIFICATION (Articles 33 & 34)
// ===========================================================================

router.get(
  '/admin/breach-notifications',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const breaches = Array.from(breachNotifications.values());
    recordAudit(req, 'admin.breach_notifications.list', 'breach_notification', null, {
      count: breaches.length,
    });
    res.json({ breaches });
  }
);

router.post(
  '/admin/breach-notifications',
  adminLimiter,
  requireAdmin,
  (req: Request, res: Response) => {
    const {
      title,
      description,
      discoveredAt,
      occurredAt,
      affectedUsersCount,
      dataCategories,
      severity,
      containmentMeasures,
    } = req.body ?? {};

    if (typeof title !== 'string' || title.trim().length === 0) {
      res.status(400).json({ error: 'title is required' });
      return;
    }
    if (typeof description !== 'string' || description.trim().length === 0) {
      res.status(400).json({ error: 'description is required' });
      return;
    }
    const allowedSeverity = ['low', 'medium', 'high', 'critical'];
    if (severity !== undefined && !allowedSeverity.includes(severity)) {
      res.status(400).json({ error: 'Invalid severity' });
      return;
    }

    const timestamp = nowIso();
    const breach: BreachNotification = {
      id: uuidv4(),
      title,
      description,
      discoveredAt: typeof discoveredAt === 'string' ? discoveredAt : timestamp,
      occurredAt: typeof occurredAt === 'string' ? occurredAt : null