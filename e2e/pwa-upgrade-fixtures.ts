import { createServer, request } from 'node:http';
import { assertLoopbackE2eUrl } from '../scripts/e2e-environment.mjs';
import { test as base, expect } from './fixtures';
import { invitedDevice } from './invited-device';

type UpgradeServer = { origin: string; useNextBuild(): void; holdNextWorkerScript(): () => void; slowNextBuild(ms: number): void };

/**
 * Each test owns one browser origin and can atomically change the release it
 * serves. A real service worker fetches the actual Vite bundles through HTTP;
 * there is no fake registration, waiting event or SKIP_WAITING in the test.
 */
export const test = base.extend<{ upgradeServer: UpgradeServer }>({
  upgradeServer: async ({ browserName }, provide) => {
    if (browserName !== 'chromium') throw new Error('The real PWA lifecycle suite requires Chromium');
    const previous = assertLoopbackE2eUrl(process.env.LOGBOOK_TEST_URL || 'http://127.0.0.1:4173');
    const next = assertLoopbackE2eUrl(process.env.LOGBOOK_E2E_NEXT_URL || '');
    let target = previous;
    let workerScriptGate: { promise: Promise<void>; release: () => void } | undefined;
    let nextDelay = 0;
    const server = createServer(async (incoming, outgoing) => {
      // Forward paths only to the two validated loopback previews. Neither an
      // absolute request URL nor a Host header can select an external target.
      if (incoming.url === '/api/auth/session' && incoming.method === 'POST') {
        // Serve the real signed-out HTTP contract on the loopback origin.
        // Playwright routing cannot reliably intercept a controlled page.
        outgoing.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          .end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      if (!incoming.url?.startsWith('/') || incoming.url.startsWith('//')
        || (incoming.method !== 'GET' && incoming.method !== 'HEAD')) {
        outgoing.writeHead(400).end();
        return;
      }
      const destination = new URL(target);
      // Hold the real replacement script, not a synthetic lifecycle event.
      // Network metadata can announce the release before its installation.
      if (target === next && incoming.url.split('?')[0] === '/sw.js') {
        await workerScriptGate?.promise;
        if (outgoing.destroyed) return;
      }
      if (target === next && nextDelay > 0) {
        await new Promise(resolve => setTimeout(resolve, nextDelay));
        if (outgoing.destroyed) return;
      }
      const upstream = request(destination, {
        path: incoming.url,
        method: incoming.method,
        headers: { ...incoming.headers, host: destination.host },
      }, response => {
        outgoing.writeHead(response.statusCode ?? 502, {
          ...response.headers,
          'cache-control': 'no-store',
        });
        response.pipe(outgoing);
      });
      upstream.on('error', () => {
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end();
      });
      outgoing.on('close', () => upstream.destroy());
      upstream.end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Upgrade preview unavailable');
      await provide({
        origin: assertLoopbackE2eUrl(`http://127.0.0.1:${address.port}`),
        useNextBuild: () => { target = next; },
        slowNextBuild: ms => { nextDelay = ms; },
        holdNextWorkerScript: () => {
          if (workerScriptGate) throw new Error('Worker script already held');
          let release!: () => void;
          const promise = new Promise<void>(resolve => { release = resolve; });
          const gate = { promise, release };
          workerScriptGate = gate;
          return () => {
            if (workerScriptGate === gate) workerScriptGate = undefined;
            gate.release();
          };
        },
      });
    } finally {
      workerScriptGate?.release();
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    }
  },
  baseURL: async ({ upgradeServer }, provide) => {
    await provide(upgradeServer.origin);
  },
  storageState: async ({ upgradeServer }, provide) => {
    await provide(invitedDevice(upgradeServer.origin));
  },
});

export { expect };
