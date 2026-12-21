import crypto from 'crypto';
import { logger } from '../utils/logger';
import { cryptoService } from './crypto.service';

/**
 * PCI DSS Payment Tokenization Service
 *
 * Implements PCI DSS Level 1 requirements for cardholder data handling:
 * - Cardholder data minimization: PAN/CVV are never persisted internally.
 * - Tokenization: card data is exchanged with an external PCI-compliant
 *   processor for an opaque token reference.
 * - Strong cryptography: all token references and metadata are encrypted
 *   at rest via crypto.service (AES-256-GCM).
 * - Least-privilege access: every operation requires an explicit, scoped
 *   authorization context.
 * - Audit logging: all cardholder-data-adjacent access is logged.
 */

export interface CardInput {
  /** Primary Account Number. Never persisted or logged. */
  pan: string;
  /** Card Verification Value. Never persisted or logged. */
  cvv: string;
  expMonth: number;
  expYear: number;
  cardholderName?: string;
}

export interface TokenMetadata {
  tokenId: string;
  last4: string;
  brand: string;
  expMonth: number;
  expYear: number;
  createdAt: string;
  processor: string;
}

export interface AccessContext {
  /** Identity of the caller requesting access. */
  actorId: string;
  /** Scoped permissions granted to the caller. */
  scopes: PaymentScope[];
  /** Correlation id for audit trails. */
  requestId?: string;
}

export type PaymentScope =
  | 'payment:tokenize'
  | 'payment:read_metadata'
  | 'payment:detokenize'
  | 'payment:revoke';

export interface ProcessorTokenResponse {
  tokenId: string;
  last4: string;
  brand: string;
}

export interface PaymentProcessorClient {
  createToken(card: CardInput): Promise<ProcessorTokenResponse>;
  revokeToken(tokenId: string): Promise<void>;
}

export class PaymentTokenError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'PaymentTokenError';
  }
}

const ALLOWED_SCOPES: ReadonlySet<PaymentScope> = new Set<PaymentScope>([
  'payment:tokenize',
  'payment:read_metadata',
  'payment:detokenize',
  'payment:revoke',
]);

const PAN_PATTERN = /^\d{12,19}$/;
const CVV_PATTERN = /^\d{3,4}$/;

/**
 * In-memory store of encrypted token metadata. In production this is backed
 * by a segmented, encrypted datastore. Only token references and non-sensitive
 * metadata (last4, brand, expiry) are ever stored.
 */
const tokenStore = new Map<string, string>();

function assertScope(ctx: AccessContext, required: PaymentScope): void {
  if (!ctx || !ctx.actorId) {
    throw new PaymentTokenError('Missing access context', 'ACCESS_DENIED');
  }
  if (!ctx.scopes || !ctx.scopes.some((s) => ALLOWED_SCOPES.has(s) && s === required)) {
    throw new PaymentTokenError(
      `Actor ${ctx.actorId} lacks required scope ${required}`,
      'ACCESS_DENIED',
    );
  }
}

function auditLog(
  action: string,
  ctx: AccessContext,
  details: Record<string, unknown> = {},
): void {
  // Never include PAN, CVV, or full token material in audit logs.
  logger.info('pci.audit', {
    action,
    actorId: ctx.actorId,
    requestId: ctx.requestId,
    timestamp: new Date().toISOString(),
    ...details,
  });
}

function validateCardInput(card: CardInput): void {
  if (!card || typeof card.pan !== 'string' || !PAN_PATTERN.test(card.pan)) {
    throw new PaymentTokenError('Invalid card number', 'INVALID_CARD');
  }
  if (typeof card.cvv !== 'string' || !CVV_PATTERN.test(card.cvv)) {
    throw new PaymentTokenError('Invalid CVV', 'INVALID_CARD');
  }
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  if (
    !Number.isInteger(card.expMonth) ||
    card.expMonth < 1 ||
    card.expMonth > 12 ||
    !Number.isInteger(card.expYear) ||
    card.expYear < currentYear ||
    (card.expYear === currentYear && card.expMonth < currentMonth)
  ) {
    throw new PaymentTokenError('Invalid or expired card', 'INVALID_CARD');
  }
}

export class PaymentTokenService {
  constructor(private readonly processor: PaymentProcessorClient) {}

  /**
   * Tokenizes card data via the external processor. PAN and CVV are passed
   * through in-memory only and are never persisted or logged.
   */
  async tokenizeCard(card: CardInput, ctx: AccessContext): Promise<TokenMetadata> {
    assertScope(ctx, 'payment:tokenize');
    validateCardInput(card);

    auditLog('tokenize.start', ctx, {
      brandHint: card.pan.slice(0, 1),
      last4: card.pan.slice(-4),
    });

    let response: ProcessorTokenResponse;
    try {
      response = await this.processor.createToken(card);
    } catch (err) {
      auditLog('tokenize.failed', ctx, { reason: 'processor_error' });
      throw new PaymentTokenError('Tokenization failed', 'PROCESSOR_ERROR');
    }

    const metadata: TokenMetadata = {
      tokenId: response.tokenId,
      last4: response.last4,
      brand: response.brand,
      expMonth: card.expMonth,
      expYear: card.expYear,
      createdAt: new Date().toISOString(),
      processor: 'external',
    };

    const encrypted = cryptoService.encrypt(JSON.stringify(metadata));
    tokenStore.set(response.tokenId, encrypted);

    auditLog('tokenize.success', ctx, {
      tokenId: response.tokenId,
      last4: response.last4,
      brand: response.brand,
    });

    return metadata;
  }

  /**
   * Retrieves non-sensitive token metadata. Requires least-privilege scope.
   */
  async getTokenMetadata(tokenId: string, ctx: AccessContext): Promise<TokenMetadata> {
    assertScope(ctx, 'payment:read_metadata');
    auditLog('metadata.read', ctx, { tokenId });

    const encrypted = tokenStore.get(tokenId);
    if (!encrypted) {
      throw new PaymentTokenError('Token not found', 'NOT_FOUND');
    }
    const decrypted = cryptoService.decrypt(encrypted);
    return JSON.parse(decrypted) as TokenMetadata;
  }

  /**
   * Revokes a token at the processor and removes local metadata.
   */
  async revokeToken(tokenId: string, ctx: AccessContext): Promise<void> {
    assertScope(ctx, 'payment:revoke');
    auditLog('token.revoke', ctx, { tokenId });

    if (!tokenStore.has(tokenId)) {
      throw new PaymentTokenError('Token not found', 'NOT_FOUND');
    }

    try {
      await this.processor.revokeToken(tokenId);
    } catch (err) {
      auditLog('token.revoke_failed', ctx, { tokenId, reason: 'processor_error' });
      throw new PaymentTokenError('Revocation failed', 'PROCESSOR_ERROR');
    }

    tokenStore.delete(tokenId);
    auditLog('token.revoked', ctx, { tokenId });
  }

  /**
   * Generates a cryptographically strong opaque reference for internal use.
   * This is not a PAN substitute and carries no cardholder data.
   */
  static generateReference(): string {
    return `tok_${crypto.randomBytes(24).toString('hex')}`;
  }
}

export default PaymentTokenService;