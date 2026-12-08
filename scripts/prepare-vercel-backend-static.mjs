import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const outputDirectory = 'vercel-backend-static';

rmSync(outputDirectory, { recursive: true, force: true });
mkdirSync(outputDirectory, { recursive: true });
writeFileSync(
  `${outputDirectory}/backend-only.txt`,
  'TheLogBook frontend is migrating to Cloudflare. The Vercel source build is retired: this placeholder contains no Functions, cron or PWA assets.\n',
  'utf8',
);
