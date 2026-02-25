// ─── Payment State Machine ──────────────────────────────────────────────────

export enum PaymentState {
  PENDING = "PENDING",
  AUTHORIZED = "AUTHORIZED",
  CAPTURED = "CAPTURED",
  REFUNDED = "REFUNDED",
  VOIDED = "VOIDED",
  FAILED = "FAILED",
}

export type PaymentTransition = "authorize" | "capture" | "refund" | "void" | "fail";

export const VALID_TRANSITIONS: Record<PaymentState, PaymentTransition[]> = {
  [PaymentState.PENDING]: ["authorize", "fail"],
  [PaymentState.AUTHORIZED]: ["capture", "void", "fail"],
  [PaymentState.CAPTURED]: ["refund"],
  [PaymentState.REFUNDED]: [],
  [PaymentState.VOIDED]: [],
  [PaymentState.FAILED]: [],
};

// ─── Idempotency ─────────────────────────────────────────────────────────────

export interface IdempotencyRecord {
  key: string;
  endpoint: string;
  requestBodyHash: string;
  responseStatus: number;
  responseBody: unknown;
  createdAt: Date;
  expiresAt: Date;
}

// ─── Payment Record ───────────────────────────────────────────────────────────

export interface PaymentRecord {
  id: string;
  state: PaymentState;
  amount: number;
  currency: "USD" | "EUR" | "GBP";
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

// ─── Authorize ───────────────────────────────────────────────────────────────

export interface AuthorizeRequest {
  amount: number;
  currency: "USD" | "EUR" | "GBP";
  paymentMethodId: string;
  merchantId: string;
  metadata?: Record<string, string>;
}

export interface AuthorizeResponse {
  id: string;
  state: PaymentState.AUTHORIZED;
  amount: number;
  currency: "USD" | "EUR" | "GBP";
  idempotencyKey: string;
  createdAt: string;
  expiresAt: string;
  replayed?: true;
}

// ─── Capture ─────────────────────────────────────────────────────────────────

export interface CaptureRequest {
  paymentId: string;
  amount?: number;
}

export interface CaptureResponse {
  id: string;
  state: PaymentState.CAPTURED;
  capturedAmount: number;
  idempotencyKey: string;
  capturedAt: string;
  replayed?: true;
}

// ─── Refund ───────────────────────────────────────────────────────────────────

export type RefundReason = "duplicate" | "fraudulent" | "requested_by_customer";

export interface RefundRequest {
  paymentId: string;
  amount: number;
  reason: RefundReason;
}

export interface RefundResponse {
  id: string;
  paymentId: string;
  state: PaymentState.REFUNDED;
  refundedAmount: number;
  idempotencyKey: string;
  refundedAt: string;
  replayed?: true;
}

// ─── Webhook ─────────────────────────────────────────────────────────────────

export type WebhookEventType =
  | "payment.authorized"
  | "payment.captured"
  | "payment.refunded"
  | "payment.voided"
  | "payment.failed";

export interface WebhookEvent {
  eventId: string;
  type: WebhookEventType;
  paymentId: string;
  timestamp: string;
  data: Record<string, unknown>;
  attemptNumber: number;
}

export interface WebhookResponse {
  received: true;
  eventId: string;
  alreadyProcessed: boolean;
}

// ─── Errors ───────────────────────────────────────────────────────────────────

export type ApiErrorCode =
  | "MISSING_IDEMPOTENCY_KEY"
  | "IDEMPOTENCY_KEY_REUSE"
  | "INVALID_STATE_TRANSITION"
  | "PAYMENT_NOT_FOUND"
  | "CARD_DECLINED";

export interface ApiError {
  code: ApiErrorCode;
  message: string;
}
