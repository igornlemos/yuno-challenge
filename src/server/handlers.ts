import { http, HttpResponse } from "msw";
import { randomUUID } from "node:crypto";
import {
  PaymentState,
  VALID_TRANSITIONS,
  type AuthorizeRequest,
  type AuthorizeResponse,
  type CaptureRequest,
  type CaptureResponse,
  type RefundRequest,
  type RefundResponse,
  type WebhookEvent,
  type WebhookResponse,
  type ApiError,
  type PaymentRecord,
} from "../types/payment.js";
import {
  checkIdempotent,
  completeIdempotent,
  hashBody,
  paymentStore,
  processedWebhooks,
} from "./store.js";

const BASE_URL = "http://api.test";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function errorResponse(status: number, code: ApiError["code"], message: string) {
  return HttpResponse.json({ code, message }, { status });
}

function getIdempotencyKey(request: Request): string | null {
  return request.headers.get("Idempotency-Key");
}

// ─── POST /authorize ─────────────────────────────────────────────────────────

const authorizeHandler = http.post(`${BASE_URL}/authorize`, async ({ request }) => {
  const key = getIdempotencyKey(request);
  if (!key) {
    return errorResponse(422, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required");
  }

  const body = (await request.json()) as AuthorizeRequest;
  const bodyHash = hashBody(body);

  const result = await checkIdempotent(key, "/authorize", bodyHash);

  if (result.type === "CONFLICT") {
    return errorResponse(409, "IDEMPOTENCY_KEY_REUSE", "Idempotency key used with different request body");
  }

  if (result.type === "CACHED") {
    const cached = result.record.responseBody as AuthorizeResponse;
    return HttpResponse.json(
      { ...cached, replayed: true },
      { status: 200 }
    );
  }

  try {
    // Simulate card declined for specific test paymentMethodIds
    if (body.paymentMethodId === "pm_declined") {
      return errorResponse(402, "CARD_DECLINED", "Card was declined");
    }

    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // 7 days
    const paymentId = randomUUID();

    const payment: PaymentRecord = {
      id: paymentId,
      state: PaymentState.AUTHORIZED,
      amount: body.amount,
      currency: body.currency,
      paymentMethodId: body.paymentMethodId,
      merchantId: body.merchantId,
      ...(body.metadata !== undefined && { metadata: body.metadata }),
      idempotencyKey: key,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
    };

    paymentStore.set(paymentId, payment);

    const responseBody: AuthorizeResponse = {
      id: paymentId,
      state: PaymentState.AUTHORIZED,
      amount: body.amount,
      currency: body.currency,
      idempotencyKey: key,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
    };

    completeIdempotent(key, "/authorize", bodyHash, 201, responseBody);
    return HttpResponse.json(responseBody, { status: 201 });
  } finally {
    result.unlock();
  }
});

// ─── POST /capture ────────────────────────────────────────────────────────────

const captureHandler = http.post(`${BASE_URL}/capture`, async ({ request }) => {
  const key = getIdempotencyKey(request);
  if (!key) {
    return errorResponse(422, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required");
  }

  const body = (await request.json()) as CaptureRequest;
  const bodyHash = hashBody(body);

  const result = await checkIdempotent(key, "/capture", bodyHash);

  if (result.type === "CONFLICT") {
    return errorResponse(409, "IDEMPOTENCY_KEY_REUSE", "Idempotency key used with different request body");
  }

  if (result.type === "CACHED") {
    const cached = result.record.responseBody as CaptureResponse;
    return HttpResponse.json(
      { ...cached, replayed: true },
      { status: 200 }
    );
  }

  try {
    const payment = paymentStore.get(body.paymentId);
    if (!payment) {
      return errorResponse(404, "PAYMENT_NOT_FOUND", `Payment ${body.paymentId} not found`);
    }

    const validTransitions = VALID_TRANSITIONS[payment.state];
    if (!validTransitions.includes("capture")) {
      return errorResponse(
        409,
        "INVALID_STATE_TRANSITION",
        `Cannot capture payment in state ${payment.state}`
      );
    }

    const capturedAmount = body.amount ?? payment.amount;
    const capturedAt = new Date().toISOString();

    payment.state = PaymentState.CAPTURED;
    payment.capturedAmount = capturedAmount;
    payment.capturedAt = capturedAt;

    const responseBody: CaptureResponse = {
      id: payment.id,
      state: PaymentState.CAPTURED,
      capturedAmount,
      idempotencyKey: key,
      capturedAt,
    };

    completeIdempotent(key, "/capture", bodyHash, 200, responseBody);
    return HttpResponse.json(responseBody, { status: 200 });
  } finally {
    result.unlock();
  }
});

// ─── POST /refund ─────────────────────────────────────────────────────────────

const refundHandler = http.post(`${BASE_URL}/refund`, async ({ request }) => {
  const key = getIdempotencyKey(request);
  if (!key) {
    return errorResponse(422, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required");
  }

  const body = (await request.json()) as RefundRequest;
  const bodyHash = hashBody(body);

  const result = await checkIdempotent(key, "/refund", bodyHash);

  if (result.type === "CONFLICT") {
    return errorResponse(409, "IDEMPOTENCY_KEY_REUSE", "Idempotency key used with different request body");
  }

  if (result.type === "CACHED") {
    const cached = result.record.responseBody as RefundResponse;
    return HttpResponse.json(
      { ...cached, replayed: true },
      { status: 200 }
    );
  }

  try {
    const payment = paymentStore.get(body.paymentId);
    if (!payment) {
      return errorResponse(404, "PAYMENT_NOT_FOUND", `Payment ${body.paymentId} not found`);
    }

    const validTransitions = VALID_TRANSITIONS[payment.state];
    if (!validTransitions.includes("refund")) {
      return errorResponse(
        409,
        "INVALID_STATE_TRANSITION",
        `Cannot refund payment in state ${payment.state}`
      );
    }

    const refundedAt = new Date().toISOString();
    payment.state = PaymentState.REFUNDED;
    payment.refundedAmount = body.amount;
    payment.refundedAt = refundedAt;

    const refundId = randomUUID();
    const responseBody: RefundResponse = {
      id: refundId,
      paymentId: body.paymentId,
      state: PaymentState.REFUNDED,
      refundedAmount: body.amount,
      idempotencyKey: key,
      refundedAt,
    };

    completeIdempotent(key, "/refund", bodyHash, 200, responseBody);
    return HttpResponse.json(responseBody, { status: 200 });
  } finally {
    result.unlock();
  }
});

// ─── POST /webhooks ───────────────────────────────────────────────────────────

const webhookHandler = http.post(`${BASE_URL}/webhooks`, async ({ request }) => {
  const body = (await request.json()) as WebhookEvent;

  const alreadyProcessed = processedWebhooks.has(body.eventId);
  if (!alreadyProcessed) {
    processedWebhooks.add(body.eventId);
  }

  const responseBody: WebhookResponse = {
    received: true,
    eventId: body.eventId,
    alreadyProcessed,
  };

  return HttpResponse.json(responseBody, { status: 200 });
});

// ─── Exports ──────────────────────────────────────────────────────────────────

export const handlers = [
  authorizeHandler,
  captureHandler,
  refundHandler,
  webhookHandler,
];
