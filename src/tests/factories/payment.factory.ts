import type { AuthorizeRequest, CaptureRequest, RefundRequest } from "../../types/payment.js";

export function makeAuthorizeBody(overrides: Partial<AuthorizeRequest> = {}): AuthorizeRequest {
  return {
    amount: 10_000,
    currency: "USD",
    paymentMethodId: "pm_test_visa",
    merchantId: "mer_001",
    ...overrides,
  };
}

export function makeCaptureBody(
  paymentId: string,
  overrides: Partial<Omit<CaptureRequest, "paymentId">> = {}
): CaptureRequest {
  return { paymentId, ...overrides };
}

export function makeRefundBody(
  paymentId: string,
  overrides: Partial<Omit<RefundRequest, "paymentId">> = {}
): RefundRequest {
  return {
    paymentId,
    amount: 10_000,
    reason: "requested_by_customer",
    ...overrides,
  };
}
