import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { closeDb, getDb, initSchema, seedDatabase } from './src/server/db.ts';
import { createApiRouter } from './src/server/apiRouter.ts';
import { runSixAgentWorkflow } from './src/server/graph/workflow.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function bootstrapDatabase(): Promise<void> {
  const db = getDb();
  initSchema(db);
  seedDatabase(db);

  // Pre-run one initial six-agent workflow on DIS-001 if no recovery plans exist yet
  const existingPlans = db.prepare('SELECT COUNT(*) as c FROM recovery_plans').get() as { c: number };
  if (existingPlans.c === 0) {
    const firstDisruption = db.prepare('SELECT id FROM disruptions ORDER BY id ASC LIMIT 1').get() as
      | { id: number }
      | undefined;
    if (firstDisruption) {
      await runSixAgentWorkflow(firstDisruption.id);
    }
  }
}

export async function createServer() {
  await bootstrapDatabase();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Basic security headers (compatible with preview iframe embedding)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Mount shared AeroNexus API router
  const apiRouter = createApiRouter();
  app.use('/api', apiRouter);

  // Also expose Twilio webhook at top-level /webhooks/twilio
  app.post('/webhooks/twilio', (req, res, next) => {
    req.url = '/webhooks/twilio';
    apiRouter(req, res, next);
  });

  // Return JSON 404 for unknown API paths instead of SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // JSON error handler (handles malformed JSON payloads without exposing stack traces)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : 500;
    if (status === 400 && (err as { type?: string })?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: status < 500 ? 'Bad request.' : 'Internal server error.',
    });
  });

  const distDir = path.resolve(__dirname, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  const hasDistBuild = fs.existsSync(distIndex);
  const isDevRunner =
    process.env.npm_lifecycle_event === 'dev' ||
    process.execArgv.some((arg) => arg.includes('tsx'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.env.npm_lifecycle_event === 'start' ||
    (hasDistBuild && !isDevRunner);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    if (!hasDistBuild) {
      throw new Error('Production build not found at dist/index.html. Run "npm run build" before starting.');
    }
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(distIndex);
    });
  }

  return app;
}

function isRunningDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isRunningDirectly()) {
  const port = Number(process.env.PORT) || 3000;
  createServer()
    .then((app) => {
      const server = app.listen(port, '0.0.0.0', () => {
        console.log(`AeroNexus Command Centre running on http://0.0.0.0:${port}`);
      });

      const shutdown = () => {
        server.close(() => {
          closeDb();
          process.exit(0);
        });
        setTimeout(() => {
          closeDb();
          process.exit(0);
        }, 5000).unref();
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start AeroNexus server:', err);
      process.exit(1);
    });
}
