export enum PaymentStatus {
  PENDING = 'PENDING',
  AUTHORIZED = 'AUTHORIZED',
  CAPTURED = 'CAPTURED',
  REFUNDED = 'REFUNDED',
  VOIDED = 'VOIDED',
  FAILED = 'FAILED',
}

export interface Payment {
  id: string;
  state: PaymentStatus;
  amount: number;
  currency: string;
  paymentMethodId: string;
  merchantId: string;
  metadata?: Record<string, string>;
  idempotencyKey: string;
  createdAt: string;
  expiresAt: string;
  capturedAmount?: number;
  capturedAt?: string;
  refundedAmount?: number;
  refundedAt?: string;
}

export interface AuthorizeBody {
  amount: number;
  currency: string;
  paymentMethodId: string;
  merchantId: string;
  metadata?: Record<string, string>;
  simulateTimeout?: boolean;
}

export interface CaptureBody {
  paymentId: string;
  amount?: number;
  simulateTimeout?: boolean;
}

export interface RefundBody {
  paymentId: string;
  amount: number;
  reason: 'duplicate' | 'fraudulent' | 'requested_by_customer';
  simulateTimeout?: boolean;
}

export interface IdempotencyEntry {
  statusCode: number;
  body: unknown;
  payloadHash: string;
}

export class PaymentError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'PaymentError';
  }
}
