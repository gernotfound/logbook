import { decodeDatedDraft, encodeDatedDraft } from './datedDraftRecord';
import { requiredUpdateRecoveryRegistry } from './requiredUpdateRecovery';
import { decodeDeviceRecord, openScopedDeviceRecord } from './scopedDeviceRecord';
import { draftRegistry } from '../utils/draftRegistry';

type Values = Record<string, string>;

/**
 * A dated draft of an account. The Web Lock leaves one editor at a time; every
 * step still checks that the stored copy is the one this editor last saw.
 */
export async function openScopedDatedDraft({
    name, owner, revision, permitted, check,
}: { name: string; owner: string; revision: number; permitted: () => boolean;
    /** Refuses values that no editor can use. */
    check?: (values: Values) => void }) {
    if (!owner.startsWith('user:') || !Number.isSafeInteger(revision) || revision < 1) {
        throw new Error('Consenso della bozza non verificabile.');
    }
    const device = await openScopedDeviceRecord(owner, name, permitted);
    try {
        const stored = device.read();
        let observed = stored.raw;
        const { raw, plaintext } = stored;
        let values = raw === null || plaintext === null ? null : decodeDeviceRecord({ name, raw }, () => {
            const decoded = decodeDatedDraft(plaintext, owner, revision);
            if (decoded) check?.(decoded);
            return decoded;
        });
        const verify = () => {
            if (device.read().raw !== observed) {
                throw new Error('Bozza cambiata: copia più recente conservata.');
            }
        };
        draftRegistry.register(verify);
        const unregisterRecovery = requiredUpdateRecoveryRegistry.register(verify);
        const close = () => {
            draftRegistry.unregister(verify);
            unregisterRecovery();
            void device.close();
        };
        const replace = (next: Values | null) => {
            observed = device.replace(observed, next === null ? null : encodeDatedDraft(owner, next, revision));
            values = next;
        };
        return {
            current: () => { verify(); return values; },
            replace: (next: Values) => replace(next),
            clear: () => replace(null),
            discard: () => { replace(null); close(); },
            close,
        };
    } catch (error) {
        void device.close();
        throw error;
    }
}
