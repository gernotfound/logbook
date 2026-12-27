/** Progress of a real Service Worker installation: files still missing on the
 * device when it started, and how many of them have been stored since. */
export type PWAInstallProgress = { completed: number; total: number };

const MESSAGE_TYPE = 'LOGBOOK_INSTALL_PROGRESS';

export function parseInstallProgress(data: unknown): PWAInstallProgress | null {
  if (typeof data !== 'object' || data === null) return null;
  const { type, completed, total } = data as Record<string, unknown>;
  if (type !== MESSAGE_TYPE || !Number.isSafeInteger(completed) || !Number.isSafeInteger(total)) return null;
  const progress = { completed: completed as number, total: total as number };
  return progress.completed >= 1 && progress.completed <= progress.total ? progress : null;
}

type PrecacheStep = { event?: Event; request: Request; response?: Response; error?: Error };

/**
 * Precaching plugin that reports each newly stored file. Files kept from the
 * previous release complete at once: counting them would make the percentage
 * jump, so only the missing ones are part of the total. Reporting is optional:
 * no failure here may stop or slow down the installation.
 */
export function createInstallProgressPlugin(
  readMissingUrls: () => Promise<Set<string>>,
  announce: (message: PWAInstallProgress & { type: string }) => Promise<unknown>,
) {
  let missing: Promise<Set<string>> | undefined;
  let completed = 0;
  return {
    // Awaited before the first file is stored, so the snapshot is complete.
    async handlerWillStart({ event }: PrecacheStep): Promise<void> {
      if (event?.type !== 'install') return;
      missing ??= readMissingUrls().catch(() => new Set<string>());
      await missing;
    },
    async handlerDidComplete({ event, request, response, error }: PrecacheStep): Promise<void> {
      // Workbox reports a failed download as a missing response, not as an error.
      if (event?.type !== 'install' || error || !response) return;
      const urls = await missing;
      if (!urls?.has(request.url)) return;
      completed++;
      void announce({ type: MESSAGE_TYPE, completed, total: urls.size }).catch(() => undefined);
    },
  };
}
