import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleTopicalMapApi } from './server/router';

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function createApiMiddleware(env: Record<string, string | undefined>) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = req.url ?? '';
    const pathname = url.split('?')[0] ?? '';

    if (!pathname.startsWith('/api/topical-map/')) {
      return next();
    }

    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(', '));
      }

      const body = await readBody(req);
      const host = req.headers.host || 'localhost:5173';
      const webReq = new Request(`http://${host}${url}`, {
        method: req.method || 'GET',
        headers,
        body,
      });

      const webRes = await handleTopicalMapApi(webReq, env, req.socket.remoteAddress);
      res.statusCode = webRes.status;
      webRes.headers.forEach((val, key) => {
        res.setHeader(key, val);
      });

      if (webRes.body) {
        const reader = webRes.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
        res.end();
      } else {
        res.end();
      }
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : 'Internal server error',
        }),
      );
    }
  };
}

function topicalMapApiPlugin(env: Record<string, string | undefined>): Plugin {
  return {
    name: 'topical-map-api',
    configureServer(server) {
      server.middlewares.use(createApiMiddleware(env));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createApiMiddleware(env));
    },
  };
}

export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), '');
  const mergedEnv: Record<string, string | undefined> = { ...fileEnv, ...process.env };

  return {
    plugins: [react(), topicalMapApiPlugin(mergedEnv)],
    server: {
      port: 5173,
    },
  };
});
