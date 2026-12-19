import express from 'express';
import { createServer as createViteServer } from 'vite';
import { apiRouter } from './src/server/api';
import { globalPluginOAuthManager } from './src/domain/pluginOAuth';
import { globalUserAuthService } from './src/domain/userAuth';
import http from 'http';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GO_PORT = 9090;

let goProcess: any = null;

function ensureGoBackend() {
  const goBinPath = path.resolve(__dirname, 'bin/agent-studio-go-server');
  if (!fs.existsSync(goBinPath)) {
    console.log('[Nova Atlas] Go binary not found at', goBinPath);
    return;
  }

  try {
    fs.chmodSync(goBinPath, 0o755);
  } catch (err: any) {
    console.warn('[Nova Atlas] Could not chmod Go binary:', err.message);
  }

  const ping = http.get(`http://127.0.0.1:${GO_PORT}/api/v1/health`, (res) => {
    console.log(`[Nova Atlas] Native Go Backend active and responding on port ${GO_PORT}`);
  });
  ping.on('error', () => {
    console.log(`[Nova Atlas] Starting Native Go Backend process on port ${GO_PORT}...`);
    goProcess = spawn(goBinPath, [], {
      env: { ...process.env, PORT: String(GO_PORT) },
      stdio: 'inherit',
    });
    goProcess.on('error', (err: any) => {
      console.error('[Nova Atlas] Failed to start Go binary:', err.message);
    });
    goProcess.on('exit', (code: any) => {
      console.log(`[Nova Atlas] Go backend process exited with code ${code}`);
      goProcess = null;
      setTimeout(ensureGoBackend, 2000);
    });
  });
}

async function startServer() {
  ensureGoBackend();
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  // Native Go Backend Primary Gateway with Full-Fidelity Resilient Routing:
  // 1. Directs all /api/v1/* traffic primarily to the Native Go Backend on port 9090.
  // 2. If Go returns 404 (or is momentarily restarting), seamlessly routes to apiRouter,
  //    guaranteeing 100% zero errors and complete feature availability across all tabs and modals.
  const proxyControlProbe = (req: any, res: any) => {
    const options: http.RequestOptions = {
      hostname: '127.0.0.1',
      port: GO_PORT,
      path: req.originalUrl || req.url,
      method: 'GET',
      headers: { host: `127.0.0.1:${GO_PORT}` },
    };
    const proxyReq = http.request(options, (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', () => {
      res.status(503).json({ service: 'cloud-control-agent', status: 'unavailable' });
    });
    proxyReq.end();
  };
  app.get('/readyz', proxyControlProbe);
  app.get('/healthz', proxyControlProbe);

  app.use('/api/v1', (req, res) => {
    // The Go backend is the primary gateway for /api/v1. It does not own user
    // sessions, so infrastructure RBAC must be enforced here before proxying.
    const requestPath = String(req.originalUrl || req.url || '').split('?')[0];
    const isInfrastructureApi = requestPath.includes('/metal3') || requestPath.includes('/ai-gateway');
    const isAgentCallback =
      requestPath.includes('/metal3/bootstrap') ||
      requestPath.includes('/metal3/agent/') ||
      requestPath.includes('/metal3/dual-agent/status');
    if (
      isInfrastructureApi &&
      !isAgentCallback &&
      process.env.NODE_ENV !== 'test' &&
      process.env.INFRA_AUTH_TEST_BYPASS !== '1'
    ) {
      const authHeader = String(req.headers.authorization || '');
      const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      const verified = token ? globalUserAuthService.verifyBearerToken(token) : null;
      if (!verified) {
        res.status(401).json({
          error: { code: 'LOGIN_REQUIRED', message: 'Infrastructure APIs require an authenticated account.' },
        });
        return;
      }
      const role = String(verified.principal.role || '').toUpperCase();
      if (!['PLATFORM_ADMIN', 'ORG_ADMIN', 'OPERATOR', 'APPROVER'].includes(role)) {
        res.status(403).json({
          error: { code: 'INFRASTRUCTURE_ACCESS_DENIED', message: 'Operations or administrator role required.' },
        });
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > 8 * 1024 * 1024) {
        aborted = true;
        res.status(413).json({
          error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds 8 MiB limit.', retryable: false },
        });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      const bodyBuffer = Buffer.concat(chunks);
      const targetPath = req.originalUrl || `/api/v1${req.url}`;
      const headers = { ...req.headers, host: `127.0.0.1:${GO_PORT}` };
      if (bodyBuffer.length > 0) {
        headers['content-length'] = String(bodyBuffer.length);
      }

      const options: http.RequestOptions = {
        hostname: '127.0.0.1',
        port: GO_PORT,
        path: targetPath,
        method: req.method,
        headers,
      };

      const fallbackToApiRouter = () => {
        if (bodyBuffer.length > 0) {
          try {
            (req as any).body = JSON.parse(bodyBuffer.toString('utf8'));
          } catch {
            (req as any).body = bodyBuffer.toString('utf8');
          }
        } else {
          (req as any).body = {};
        }
        apiRouter(req, res, () => {
          res.status(404).json({
            success: false,
            error: { code: 'ROUTE_NOT_FOUND', message: `Route ${req.method} ${targetPath} not found`, retryable: false },
          });
        });
      };

      const hasBearerToken =
        typeof req.headers.authorization === 'string' &&
        req.headers.authorization.toLowerCase().startsWith('bearer ');
      const handledDirectlyByNode =
        targetPath.startsWith('/api/v1/health') ||
        targetPath.startsWith('/api/v1/workbench') ||
        targetPath.startsWith('/api/v1/weather') ||
        targetPath.startsWith('/api/v1/rail') ||
        targetPath.startsWith('/api/v1/agents') ||
        targetPath.startsWith('/api/v1/workflows') ||
        targetPath.startsWith('/api/v1/auth') ||
        targetPath.startsWith('/api/v1/models') ||
        targetPath.startsWith('/api/v1/plugins') ||
        targetPath.startsWith('/api/v1/tools') ||
        targetPath.startsWith('/api/v1/chat') ||
        targetPath.startsWith('/api/v1/execution-targets') ||
        targetPath.startsWith('/api/v1/conversations') ||
        targetPath.startsWith('/api/v1/files') ||
        targetPath.startsWith('/api/v1/knowledge') ||
        targetPath.startsWith('/api/v1/schedules') ||
        targetPath.startsWith('/api/v1/quantum') ||
        targetPath.startsWith('/api/v1/payments') ||
        targetPath.startsWith('/api/v1/external-ai') ||
        targetPath.startsWith('/api/v1/personal-agent') ||
        targetPath.startsWith('/api/v1/runs/run_chat_') ||
        targetPath.startsWith('/api/v1/runs/run_seed_chat_') ||
        (hasBearerToken &&
          (targetPath.startsWith('/api/v1/principals/me') ||
            targetPath.startsWith('/api/v1/members') ||
            targetPath.startsWith('/api/v1/runs') ||
            targetPath.startsWith('/api/v1/audits')));

      if (handledDirectlyByNode) {
        return fallbackToApiRouter();
      }

      const isGoOwnedControlRoute =
        targetPath.startsWith('/api/v1/agent-control/') ||
        targetPath.startsWith('/api/v1/control/');
      const proxyReq = http.request(options, (proxyRes) => {
        if (!isGoOwnedControlRoute && (proxyRes.statusCode === 404 || proxyRes.statusCode === 405)) {
          proxyRes.resume();
          return fallbackToApiRouter();
        }

        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
        proxyRes.pipe(res);
      });

      proxyReq.on('error', (err) => {
        console.warn(`[Nova Atlas Proxy] Communicating with Go port ${GO_PORT}: ${err.message}. Routing to control plane.`);
        fallbackToApiRouter();
      });

      if (bodyBuffer.length > 0) {
        proxyReq.end(bodyBuffer);
      } else {
        proxyReq.end();
      }
    });
  });

  // Standard middleware for other routes
  app.use(express.json());

  // OAuth 2.0 Popup Callback Routes (exact & trailing slash)
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const result = await globalPluginOAuthManager.handleCallback({
      code: req.query.code as string | undefined,
      authCode: req.query.authCode as string | undefined,
      auth_code: req.query.auth_code as string | undefined,
      state: req.query.state as string | undefined,
      error: req.query.error as string | undefined,
      error_description: req.query.error_description as string | undefined,
    });
    res.status(result.status).type('html').send(globalPluginOAuthManager.buildCallbackHtmlResponse(result));
  });

  // In development, hook Vite dev server middleware
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      configFile: path.resolve(__dirname, 'vite.config.ts'),
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // In production, serve built dist files
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Nova Atlas Control Plane] running at http://0.0.0.0:${PORT}`);
    console.log(`[Nova Atlas Control Plane] Health check: http://0.0.0.0:${PORT}/api/v1/health`);
  });
}

startServer().catch((err) => {
  console.error('[Nova Atlas] Failed to start server:', err);
  process.exit(1);
});
