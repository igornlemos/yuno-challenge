import { Router, Request, Response, NextFunction } from 'express';
import { PaymentService } from '../services/payment.service';
import { IdempotencyStore, hashPayload } from '../store/idempotency.store';
import { PaymentError } from '../types';
import { emitWebhook } from '../services/webhook.service';

type RouteHandler = (req: Request) => Promise<{ statusCode: number; body: unknown }>;

function createWithIdempotency(idempotencyStore: IdempotencyStore) {
  return async function withIdempotency(
    req: Request,
    res: Response,
    next: NextFunction,
    handler: RouteHandler,
  ): Promise<void> {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.trim() === '') {
      res.status(422).json({ code: 'MISSING_IDEMPOTENCY_KEY', message: 'Missing required Idempotency-Key header' });
      return;
    }

    const payloadHash = hashPayload(req.body);

    // safeHandler converts PaymentErrors to response objects so they get cached
    const safeHandler = async (): Promise<{ statusCode: number; body: unknown }> => {
      try {
        return await handler(req);
      } catch (err) {
        if (err instanceof PaymentError) {
          return { statusCode: err.statusCode, body: { code: err.code, message: err.message } };
        }
        throw err;
      }
    };

    try {
      const { conflict, entry, replay } = await idempotencyStore.process(key, payloadHash, safeHandler);
      if (conflict) {
        res.status(409).json({ code: 'IDEMPOTENCY_KEY_REUSE', message: 'Idempotency key reused with different payload' });
        return;
      }
      if (replay && entry.statusCode < 400) {
        res.status(200).json({ ...(entry.body as object), replayed: true });
        return;
      }
      res.status(entry.statusCode).json(entry.body);
    } catch (err) {
      next(err);
    }
  };
}

export function createPaymentRouter(service: PaymentService): Router {
  const router = Router();

  // Scoped per endpoint — keys are independent across endpoints
  const authorizeStore = new IdempotencyStore();
  const captureStore = new IdempotencyStore();
  const refundStore = new IdempotencyStore();

  const withAuthorize = createWithIdempotency(authorizeStore);
  const withCapture = createWithIdempotency(captureStore);
  const withRefund = createWithIdempotency(refundStore);

  router.post('/authorize', (req: Request, res: Response, next: NextFunction) => {
    withAuthorize(req, res, next, async (r) => {
      const key = r.headers['idempotency-key'] as string;
      const payment = await service.authorize(r.body, key);
      await emitWebhook(payment, 'payment.authorized');
      return {
        statusCode: 201,
        body: {
          id: payment.id,
          state: payment.state,
          amount: payment.amount,
          currency: payment.currency,
          idempotencyKey: payment.idempotencyKey,
          createdAt: payment.createdAt,
          expiresAt: payment.expiresAt,
        },
      };
    });
  });

  router.post('/capture', (req: Request, res: Response, next: NextFunction) => {
    withCapture(req, res, next, async (r) => {
      const key = r.headers['idempotency-key'] as string;
      const payment = await service.capture(r.body);
      await emitWebhook(payment, 'payment.captured');
      return {
        statusCode: 200,
        body: {
          id: payment.id,
          state: payment.state,
          capturedAmount: payment.capturedAmount,
          idempotencyKey: key,
          capturedAt: payment.capturedAt,
        },
      };
    });
  });

  router.post('/refund', (req: Request, res: Response, next: NextFunction) => {
    withRefund(req, res, next, async (r) => {
      const key = r.headers['idempotency-key'] as string;
      const payment = await service.refund(r.body);
      await emitWebhook(payment, 'payment.refunded');
      return {
        statusCode: 200,
        body: {
          id: payment.id,
          paymentId: payment.id,
          state: payment.state,
          refundedAmount: payment.refundedAmount,
          idempotencyKey: key,
          refundedAt: payment.refundedAt,
        },
      };
    });
  });

  return router;
}
