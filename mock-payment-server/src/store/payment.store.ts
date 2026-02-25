import { Payment } from '../types';

export class PaymentStore {
  private readonly payments = new Map<string, Payment>();

  get(id: string): Payment | undefined {
    return this.payments.get(id);
  }

  set(payment: Payment): void {
    this.payments.set(payment.id, payment);
  }

  clear(): void {
    this.payments.clear();
  }
}
