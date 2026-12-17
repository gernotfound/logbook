import { decodeImport, type ImportMode } from '../backup';
import type { UserData } from '../../types';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';

export function decodeKindePortableFile(backup: unknown, owner: string, mode: ImportMode, hasConfirmation: boolean) {
    // Restore keeps its full same-owner coverage requirement. Incremental
    // import accepts the public share format or an attributable own backup,
    // never a foreign or anonymous personal archive.
    if (!backup || typeof backup !== 'object' || Array.isArray(backup)) throw new KindeCandidateBoundaryError();
    const header = backup as { owner?: unknown; type?: unknown };
    if (!(header.type === 'backup' && header.owner === owner)
        && !(mode === 'merge' && header.type === 'share')) throw new KindeCandidateBoundaryError();
    const decoded = decodeImport(backup, owner);
    if (decoded.ownerUnknown || (mode === 'restore' && (decoded.share || decoded.coverage?.scope !== 'cloud-and-device'))
        || (mode === 'merge' && !hasConfirmation)) throw new KindeCandidateBoundaryError();

    return decoded;
}

export function summarizeKindePortableFile(mode: ImportMode, restored: UserData, collisions: number) {
    return (mode === 'merge' ? 'Importazione incrementale' : 'Ripristino') + ': '
                + (restored.library?.length ?? 0) + ' esercizi, ' + (restored.routines?.length ?? 0)
                + ' schede, ' + (restored.trainingCycles?.length ?? 0) + ' cicli, '
                + (restored.history?.length ?? 0) + ' allenamenti e '
                + Object.keys(restored.nutrition ?? {}).length + ' giornate dopo l’operazione.\n'
                + collisions + ' collisioni su identificativi o giornate.\n'
                + (mode === 'merge' ? 'I valori esistenti vengono conservati.' : 'I campi presenti nel file sostituiranno quelli correnti.')
                + '\nConsenso, sessioni e prove di recupero device non vengono importati. Procedere?';
}
