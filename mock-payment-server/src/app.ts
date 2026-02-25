import express, { Request, Response, NextFunction } from 'express';
import { PaymentStore } from './store/payment.store';
import { PaymentService } from './services/payment.service';
import { createPaymentRouter } from './routes/payment.routes';

export function createApp(): express.Application {
  const app = express();
  app.use(express.json());

  const paymentStore = new PaymentStore();
  const paymentService = new PaymentService(paymentStore);
  const paymentRouter = createPaymentRouter(paymentService);

  app.use('/', paymentRouter);

  // 4-argument error handler for unhandled errors
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
  });

  return app;
}
