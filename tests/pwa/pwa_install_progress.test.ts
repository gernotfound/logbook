import { describe, expect, it, vi } from 'vitest';
import { createInstallProgressPlugin, parseInstallProgress } from '../../src/lib/pwaInstallProgress';

const url = (name: string) => `https://app.test/${name}`;
const step = (name: string, type = 'install') => ({
  event: new Event(type), request: new Request(url(name)), response: new Response('file'),
});

describe('progress of a real Service Worker installation', () => {
  it('counts only the files missing when the installation started', async () => {
    const announce = vi.fn().mockResolvedValue(undefined);
    const readMissing = vi.fn(async () => new Set([url('new-1.js'), url('new-2.js')]));
    const plugin = createInstallProgressPlugin(readMissing, announce);
    for (const name of ['kept.css', 'new-1.js', 'kept.png', 'new-2.js']) {
      await plugin.handlerWillStart(step(name));
      await plugin.handlerDidComplete(step(name));
    }
    expect(readMissing).toHaveBeenCalledOnce();
    expect(announce.mock.calls.map(([message]) => parseInstallProgress(message)))
      .toEqual([{ completed: 1, total: 2 }, { completed: 2, total: 2 }]);
  });

  it('ignores ordinary requests and files that were not stored', async () => {
    const announce = vi.fn().mockResolvedValue(undefined);
    const readMissing = vi.fn(async () => new Set([url('new.js')]));
    const plugin = createInstallProgressPlugin(readMissing, announce);
    await plugin.handlerWillStart(step('new.js', 'fetch'));
    await plugin.handlerDidComplete(step('new.js', 'fetch'));
    expect(readMissing).not.toHaveBeenCalled();
    await plugin.handlerWillStart(step('new.js'));
    await plugin.handlerDidComplete({ ...step('new.js'), error: new Error('offline') });
    await plugin.handlerDidComplete({ ...step('new.js'), response: undefined });
    expect(announce).not.toHaveBeenCalled();
  });

  it('never fails the installation when the cache cannot be read or a page cannot be reached', async () => {
    const announce = vi.fn().mockRejectedValue(new Error('no clients'));
    const unreadable = createInstallProgressPlugin(async () => { throw new Error('cache'); }, announce);
    await unreadable.handlerWillStart(step('new.js'));
    await unreadable.handlerDidComplete(step('new.js'));
    expect(announce).not.toHaveBeenCalled();
    const unreachable = createInstallProgressPlugin(async () => new Set([url('new.js')]), announce);
    await unreachable.handlerWillStart(step('new.js'));
    await unreachable.handlerDidComplete(step('new.js'));
    expect(announce).toHaveBeenCalledOnce();
  });

  it.each([
    null, 'text', { type: 'OTHER', completed: 1, total: 2 },
    { type: 'LOGBOOK_INSTALL_PROGRESS', completed: 3, total: 2 },
    { type: 'LOGBOOK_INSTALL_PROGRESS', completed: 0, total: 0 },
    { type: 'LOGBOOK_INSTALL_PROGRESS', completed: '1', total: 2 },
  ])('rejects a message that is not a valid progress: %j', data => {
    expect(parseInstallProgress(data)).toBeNull();
  });
});
