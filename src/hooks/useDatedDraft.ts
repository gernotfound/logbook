import equal from 'fast-deep-equal';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { captureSessionForOwner, isCurrentSession, type SessionSnapshot } from '../lib/sync/session';
import { deviceKey } from '../lib/sync/deviceStorage';
import { readDatedDraft, writeDatedDraft, type DatedDraftImage } from '../lib/sync/datedDraftStorage';
import { draftRegistry } from '../lib/utils/draftRegistry';
import { requiredUpdateRecoveryRegistry } from '../lib/sync/requiredUpdateRecovery';
import { useAppStore } from '../store/useAppStore';
import { BrowserStorageError } from '../lib/sync/browserStorage';
import { LocalCiphertextError } from '../lib/sync/secureArchiveCipher';
import { LocalPurgePendingError } from '../lib/sync/localPurgeFence';
import { LocalVaultLockedError, readVaultControl } from '../lib/sync/secureArchiveSession';
import { requireHealthConsentWritable } from '../lib/healthConsent';
import { DEVICE_DRAFT_FAILED, DEVICE_DRAFT_VOLATILE } from '../lib/userMessage';

const EMPTY_IMAGE: DatedDraftImage = { values: null, raw: null };

function readDraft(name: string, owner: string): DatedDraftImage {
    try {
        return readDatedDraft(name, owner);
    } catch (error) {
        if (error instanceof BrowserStorageError || error instanceof LocalVaultLockedError
            || error instanceof LocalPurgePendingError || error instanceof LocalCiphertextError) throw error;
        if (readVaultControl(owner)) throw error;
        console.warn('Bozza non leggibile, originale conservato:', error);
        return EMPTY_IMAGE;
    }
}

function mergeDraft<T extends Record<string, string>>(source: T, stored: Record<string, string> | null): T | null {
    if (!stored) return null;
    return Object.fromEntries(
        Object.entries(source).map(([field, fallback]) => [
            field,
            Object.hasOwn(stored, field) ? stored[field] : fallback,
        ]),
    ) as T;
}

function blockPersistence(error: Error) {
    console.error('Bozza sul dispositivo non leggibile o non salvata:', error);
    useAppStore.setState({
        localPersistenceBlocked: true,
        syncHealth: 'failed',
        syncPresentation: 'normal',
        saveError: DEVICE_DRAFT_FAILED,
    });
}

type CurrentDraft<T extends Record<string, string>> = {
    name: string | null;
    values: T;
    /** Typed here and not yet on the device. */
    dirty: boolean;
    session: SessionSnapshot | null;
    /** The stored copy this form loaded or last wrote. */
    observedRaw: string | null;
    scope: string | null;
};

/**
 * The guest's draft of one form and day. There is a single copy per form and
 * day: with two tabs open the last edit wins, and neither tab is ever blocked.
 */
export function useDatedDraft<T extends Record<string, string>>(kind: string, date: string, source: T) {
    const owner = useAppStore(state => state.dataOwner);
    const session = owner ? captureSessionForOwner(owner) : null;
    const name = 'draft:' + kind + ':' + date;
    const key = owner ? deviceKey(name, owner) : null;
    // The consent marker is part of the read scope: a mounted form must
    // re-check its copy when another tab changes the consent state.
    const scope = key ? JSON.stringify([key, session?.consentMarker]) : null;
    const { image, readError } = useMemo(() => {
        try {
            return { image: scope && owner ? readDraft(name, owner) : EMPTY_IMAGE, readError: null as Error | null };
        } catch (error) {
            // Never interpret an unreadable copy as an empty draft.
            return { image: EMPTY_IMAGE,
                readError: error instanceof Error ? error : new Error('Bozza non verificabile.') };
        }
    }, [scope, name, owner]);
    useEffect(() => {
        if (readError) blockPersistence(readError);
    }, [readError]);
    const [edited, setEdited] = useState<{ scope: string; values: T | null } | null>(null);
    const values = scope && edited?.scope === scope
        ? edited.values ?? source
        : mergeDraft(source, image.values) ?? source;
    const current = useRef<CurrentDraft<T>>({
        name: key ? name : null, scope, values, dirty: false, session, observedRaw: image.raw,
    });

    useLayoutEffect(() => {
        const sameScope = current.current.scope === scope;
        current.current = {
            name: key ? name : null, scope, values, session,
            dirty: sameScope && current.current.dirty,
            observedRaw: sameScope ? current.current.observedRaw : image.raw,
        };
    });

    /** Keep what was typed here, or prove that the stored copy is still readable. */
    const secure = () => {
        const draft = current.current;
        if (!draft.name) return;
        if (!draft.session || !isCurrentSession(draft.session)) {
            throw new Error('Sessione cambiata prima del salvataggio della bozza.');
        }
        if (readError) {
            blockPersistence(readError);
            throw readError;
        }
        if (!draft.dirty) {
            readDatedDraft(draft.name, draft.session.owner);
            return;
        }
        try {
            draft.observedRaw = writeDatedDraft(draft.name, draft.session.owner, draft.values);
            draft.dirty = false;
        } catch (error) {
            useAppStore.getState().setSaveError(DEVICE_DRAFT_VOLATILE);
            throw error;
        }
    };

    const ownsScope = () => Boolean(session && key && scope && isCurrentSession(session)
        && current.current.scope === scope);

    const verifyCurrentDraft = () => {
        if (!ownsScope()) throw new Error('Sessione cambiata prima della verifica della bozza.');
        secure();
    };

    const setField = <K extends keyof T>(field: K, value: T[K]) => {
        if (!ownsScope() || readError) return;
        const next = { ...current.current.values, [field]: value };
        current.current = { ...current.current, values: next, dirty: true };
        setEdited({ scope: scope!, values: next });
        try { secure(); }
        catch { /* The value stays on screen with a visible error; update and save retry the write. */ }
    };

    const clear = (expected?: T) => {
        const draft = current.current;
        if (!ownsScope() || (expected && JSON.stringify(expected) !== JSON.stringify(draft.values))) return false;
        if (readError) {
            blockPersistence(readError);
            throw readError;
        }
        try {
            requireHealthConsentWritable(session!.owner);
            // A copy typed later in another tab is not ours to remove.
            if (readDatedDraft(name, session!.owner).raw === draft.observedRaw) {
                writeDatedDraft(name, session!.owner, null);
            }
        } catch (error) {
            useAppStore.getState().setSaveError('Dati salvati. È rimasta anche la copia di quello che stavi scrivendo: se la ritrovi aperta, controlla i valori prima di salvare di nuovo.');
            throw error;
        }
        current.current = { ...draft, values: source, dirty: false, observedRaw: null };
        setEdited({ scope: scope!, values: null });
        return true;
    };

    const secureRef = useRef(secure);
    useLayoutEffect(() => { secureRef.current = secure; });

    useEffect(() => {
        const flush = () => { secureRef.current(); };
        draftRegistry.register(flush);
        const unregisterRecovery = requiredUpdateRecoveryRegistry.register(flush);
        return () => {
            unregisterRecovery();
            draftRegistry.unregister(flush);
        };
    }, []);

    return { values, changed: !equal(values, source), setField, clear, verifyCurrentDraft };
}
