import { v4 as uuidv4 } from 'uuid';
import { Payment, PaymentStatus, PaymentError, AuthorizeBody, CaptureBody, RefundBody } from '../types';
import { PaymentStore } from '../store/payment.store';

const TIMEOUT_MS = parseInt(process.env['TIMEOUT_MS'] ?? '1500', 10);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalDelay(): Promise<void> {
  const ms = 100 + Math.floor(Math.random() * 201);
  return delay(ms);
}

function timeoutDelay(): Promise<never> {
  return new Promise((_, reject) =>
    setTimeout(() => reject(new PaymentError(504, 'PROCESSOR_TIMEOUT')), TIMEOUT_MS),
  );
}

function simulatedDelay(simulateTimeout: boolean): Promise<void> {
  if (simulateTimeout) {
    return Promise.race([normalDelay().then(() => undefined), timeoutDelay()]);
  }
  return normalDelay();
}

export class PaymentService {
  constructor(private readonly store: PaymentStore) {}

  async authorize(body: AuthorizeBody, idempotencyKey: string): Promise<Payment> {
    const { amount, currency, paymentMethodId, merchantId, metadata, simulateTimeout = false } = body;

    if (typeof amount !== 'number' || amount <= 0 || !Number.isFinite(amount)) {
      throw new PaymentError(422, 'INVALID_AMOUNT', 'Amount must be a positive finite number');
    }
    if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
      throw new PaymentError(422, 'INVALID_CURRENCY', 'Currency must be a 3-letter ISO code');
    }

    await simulatedDelay(simulateTimeout);

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

    const payment: Payment = {
      id: uuidv4(),
      state: PaymentStatus.AUTHORIZED,
      amount,
      currency,
      paymentMethodId: paymentMethodId ?? '',
      merchantId: merchantId ?? '',
      metadata,
      idempotencyKey,
      createdAt: now.toISOString(),
      expiresAt,
    };

    this.store.set(payment);
    return payment;
  }

  async capture(body: CaptureBody): Promise<Payment> {
    const { paymentId, amount, simulateTimeout = false } = body;

    // Pre-delay fast-fail: check existence
    const preCheck = this.store.get(paymentId);
    if (!preCheck) {
      throw new PaymentError(404, 'PAYMENT_NOT_FOUND');
    }

    await simulatedDelay(simulateTimeout);

    // Post-delay: re-read state, validate, mutate (synchronous — no await between)
    const payment = this.store.get(paymentId);
    if (!payment) {
      throw new PaymentError(404, 'PAYMENT_NOT_FOUND');
    }
    if (payment.state !== PaymentStatus.AUTHORIZED) {
      throw new PaymentError(409, 'INVALID_STATE_TRANSITION', `Cannot capture payment in state ${payment.state}`);
    }

    const capturedAt = new Date().toISOString();
    const updated: Payment = {
      ...payment,
      state: PaymentStatus.CAPTURED,
      capturedAmount: amount ?? payment.amount,
      capturedAt,
    };
    this.store.set(updated);
    return updated;
  }

  async refund(body: RefundBody): Promise<Payment> {
    const { paymentId, amount, simulateTimeout = false } = body;

    // Pre-delay fast-fail: check existence
    const preCheck = this.store.get(paymentId);
    if (!preCheck) {
      throw new PaymentError(404, 'PAYMENT_NOT_FOUND');
    }

    await simulatedDelay(simulateTimeout);

    // Post-delay: re-read state, validate, mutate (synchronous — no await between)
    const payment = this.store.get(paymentId);
    if (!payment) {
      throw new PaymentError(404, 'PAYMENT_NOT_FOUND');
    }
    if (payment.state !== PaymentStatus.CAPTURED) {
      throw new PaymentError(409, 'INVALID_STATE_TRANSITION', `Cannot refund payment in state ${payment.state}`);
    }

    const refundedAt = new Date().toISOString();
    const updated: Payment = {
      ...payment,
      state: PaymentStatus.REFUNDED,
      refundedAmount: amount,
      refundedAt,
    };
    this.store.set(updated);
    return updated;
  }
}
