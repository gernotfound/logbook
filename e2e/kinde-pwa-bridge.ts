import { openKindeCandidateFitnessRealm, type KindeCandidateFitnessRealm } from '../src/lib/auth/kindeCandidateFitnessRealm';
import { isReloadSessionCurrent, prepareForReload } from '../src/lib/sync/reloadBarrier';
import type { DomainOperationBatch } from '../src/lib/sync/domainOperations';

type KindePwaBridge = {
  version: string;
  open: () => Promise<void>;
  close: () => void;
  submit: (operation: DomainOperationBatch) => ReturnType<KindeCandidateFitnessRealm['submit']>;
  snapshot: () => ReturnType<KindeCandidateFitnessRealm['snapshot']>;
  verifyReload: () => Promise<boolean>;
};

declare global {
  interface Window { kindePwaBridge?: KindePwaBridge }
}

// This file is a second entry of the *same Vite build* as index.html. Rollup
// therefore shares the real reload-fence module with ReloadPrompt; a separate
// library build would provide a false-positive E2E by creating a second registry.
const expected = { uid: 'k_' + 'T'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 } as const;
let realm: KindeCandidateFitnessRealm | null = null;
let generation = 0;
const bridge: KindePwaBridge = {
  version: __APP_VERSION__,
  open: async () => {
    if (realm) throw new Error('Candidate realm already opened');
    const currentGeneration = ++generation;
    const candidate = await openKindeCandidateFitnessRealm({
      expected,
      stillCurrent: () => generation === currentGeneration,
    });
    if (generation !== currentGeneration) {
      candidate.close();
      throw new Error('Candidate realm was superseded');
    }
    realm = candidate;
  },
  close: () => {
    generation += 1;
    realm?.close();
    realm = null;
  },
  submit: operation => {
    if (!realm) throw new Error('Candidate realm not open');
    return realm.submit(operation);
  },
  snapshot: () => realm?.snapshot() ?? null,
  verifyReload: async () => isReloadSessionCurrent(await prepareForReload()),
};
Object.defineProperty(window, 'kindePwaBridge', { value: bridge, configurable: false, writable: false });
