import { Hono } from 'hono';
import { env } from './env.ts';
import { errorHandler } from './errorHandler.ts';
import { requestIdMiddleware } from './middlewares/requestId.ts';
import { rateLimiter } from './middlewares/rateLimiter.ts';
import { requestValidator } from './middlewares/requestValidator.ts';
import { virtualKeyResolver } from './middlewares/virtualKeyResolver.ts';
import { budgetEnforcer } from './middlewares/budgetEnforcer.ts';
import { freeTierEnforcer } from './middlewares/freeTierEnforcer.ts';
import { proxyHandler } from './handlers/proxy.ts';
import { streamHandler } from './handlers/stream.ts';
import type { GatewayVariables } from './types.ts';

const app = new Hono<{ Variables: GatewayVariables }>();

app.onError(errorHandler);

// Middleware — order is fixed per CLAUDE.md, do not reorder
app.use('*', requestIdMiddleware);
app.use('*', rateLimiter);
app.use('/v1/*', requestValidator);
app.use('/v1/*', virtualKeyResolver);
app.use('/v1/*', freeTierEnforcer);
app.use('/v1/*', budgetEnforcer);

app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    env: env.GATEWAY_ENV,
  });
});

app.post('/v1/chat/completions', async (c) => {
  if (c.get('isStreaming')) return streamHandler(c);
  return proxyHandler(c);
});

Bun.serve({ port: env.PORT, fetch: app.fetch });
