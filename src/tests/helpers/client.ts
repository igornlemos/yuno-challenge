import type {
  AuthorizeRequest,
  AuthorizeResponse,
  CaptureRequest,
  CaptureResponse,
  RefundRequest,
  RefundResponse,
  WebhookEvent,
  WebhookResponse,
  ApiError,
} from "../../types/payment.js";

const BASE_URL = "http://api.test";

export interface ClientOptions {
  timeoutMs?: number;
}

// ─── Raw fetch helper ─────────────────────────────────────────────────────────

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs?: number
): Promise<Response> {
  if (timeoutMs === undefined) {
    return fetch(url, init);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const body = await response.json() as T | ApiError;
  if (!response.ok) {
    throw Object.assign(new Error((body as ApiError).message ?? "Request failed"), {
      status: response.status,
      body: body as ApiError,
    });
  }
  return body as T;
}

// ─── Authorization ────────────────────────────────────────────────────────────

export async function authorize(
  body: AuthorizeRequest,
  idempotencyKey: string,
  options?: ClientOptions
): Promise<AuthorizeResponse> {
  const response = await fetchWithTimeout(
    `${BASE_URL}/authorize`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    },
    options?.timeoutMs
  );
  return parseResponse<AuthorizeResponse>(response);
}

/**
 * Raw authorize — returns the Response object for status/header inspection.
 */
export async function authorizeRaw(
  body: AuthorizeRequest,
  idempotencyKey: string,
  options?: ClientOptions
): Promise<Response> {
  return fetchWithTimeout(
    `${BASE_URL}/authorize`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    },
    options?.timeoutMs
  );
}

/**
 * Authorize without an idempotency key — for testing the 422 path.
 */
export async function authorizeWithoutKey(body: AuthorizeRequest): Promise<Response> {
  return fetch(`${BASE_URL}/authorize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ─── Capture ──────────────────────────────────────────────────────────────────

export async function capture(
  body: CaptureRequest,
  idempotencyKey: string,
  options?: ClientOptions
): Promise<CaptureResponse> {
  const response = await fetchWithTimeout(
    `${BASE_URL}/capture`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    },
    options?.timeoutMs
  );
  return parseResponse<CaptureResponse>(response);
}

export async function captureRaw(
  body: CaptureRequest,
  idempotencyKey: string
): Promise<Response> {
  return fetch(`${BASE_URL}/capture`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}

export async function captureWithoutKey(body: CaptureRequest): Promise<Response> {
  return fetch(`${BASE_URL}/capture`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ─── Refund ───────────────────────────────────────────────────────────────────

export async function refund(
  body: RefundRequest,
  idempotencyKey: string,
  options?: ClientOptions
): Promise<RefundResponse> {
  const response = await fetchWithTimeout(
    `${BASE_URL}/refund`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    },
    options?.timeoutMs
  );
  return parseResponse<RefundResponse>(response);
}

export async function refundRaw(
  body: RefundRequest,
  idempotencyKey: string
): Promise<Response> {
  return fetch(`${BASE_URL}/refund`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}

export async function refundWithoutKey(body: RefundRequest): Promise<Response> {
  return fetch(`${BASE_URL}/refund`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ─── Webhooks ─────────────────────────────────────────────────────────────────

export async function sendWebhook(event: WebhookEvent): Promise<WebhookResponse> {
  const response = await fetch(`${BASE_URL}/webhooks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  });
  return parseResponse<WebhookResponse>(response);
}

export async function sendWebhookRaw(event: WebhookEvent): Promise<Response> {
  return fetch(`${BASE_URL}/webhooks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  });
}

// ─── Utilities ────────────────────────────────────────────────────────────────

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
