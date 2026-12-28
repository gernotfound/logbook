import { useEffect, useRef, useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useDialogStore } from '../store/useDialogStore';
import { INPUT_NOT_CANCELLED } from '../lib/userMessage';
import { UnreadableDeviceRecordError } from '../lib/sync/scopedDeviceRecord';
import { removeUnreadableInput } from './removeUnreadableInput';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];
type DraftSave = Awaited<ReturnType<Realm['savePlanningDraft']>>;

export function useKindeOnlineEditor<Draft extends { close: () => void; discard: () => void }>({
    realm, snapshot, open, saveDraft,
}: {
    realm: Realm; snapshot: Snapshot | null; open: (realm: Realm) => Promise<Draft>;
    saveDraft: (realm: Realm, draft: Draft) => Promise<DraftSave>;
}) {
    const latest = useRef({ realm, open });
    const saving = useRef<Draft | null>(null);
    // A confirmed save ends its draft at once, before the page receives the next one.
    const saved = useRef<Draft | null>(null);
    const [opened, setOpened] = useState<{ id: number; snapshot: Snapshot; draft: Draft; isCurrent: () => boolean; abandoned: () => boolean } | null>(null);
    const [error, setError] = useState<{ snapshot: Snapshot; reason?: unknown } | null>(null);
    const [retry, setRetry] = useState(0);
    const showAlert = useDialogStore(state => state.showAlert);
    useEffect(() => { latest.current = { realm, open }; }, [realm, open]);
    useEffect(() => {
        if (!snapshot) return;
        let cancelled = false;
        let handle: Draft | undefined;
        // A StrictMode cleanup must not start a second device-lock acquisition.
        queueMicrotask(() => {
            if (cancelled) return;
            void (async () => {
                const { realm: active, open: openCurrent } = latest.current;
                const witness = active.captureEditWitness();
                if (!witness?.isCurrent()) { setError({ snapshot }); return; }
                try {
                    handle = await openCurrent(active);
                    if (cancelled || !witness.isCurrent()) { handle.close(); return; }
                    // The same snapshot may be shown again after leaving this tab.
                    // A released device lease must not become visible again.
                    const draft = handle;
                    setOpened(previous => ({ id: (previous?.id ?? 0) + 1, snapshot, draft, abandoned: () => cancelled,
                        isCurrent: () => !cancelled && saved.current !== draft && witness.isCurrent() }));
                    setError(null);
                } catch (reason) {
                    if (!cancelled) setError({ snapshot, reason });
                }
            })();
        });
        return () => {
            cancelled = true;
            // A save owns its draft until the atomic marker/receipt path settles.
            if (saving.current !== handle) handle?.close();
        };
    }, [snapshot, retry]);
    const failed = !!snapshot && error?.snapshot === snapshot;
    const entry = snapshot && opened?.snapshot === snapshot && opened.isCurrent() && !failed ? opened : null;
    // After a save the form just used may stay on screen, not editable, until its successor is open.
    const closing = snapshot && !entry && !failed && opened && opened.snapshot !== snapshot ? opened : null;
    const reopen = () => { setError(null); setOpened(null); setRetry(value => value + 1); };
    const save = async (commit = saveDraft) => {
        if (saving.current || !entry?.isCurrent()) throw new Error('Sessione cambiata.');
        saving.current = entry.draft;
        try {
            const result = await commit(realm, entry.draft);
            if (result.draftCleared) saved.current = entry.draft;
            return result;
        } finally {
            saving.current = null;
            // Cleanup may have deferred releasing the lease while a save
            // was running. A rejected pre-stage save need not close its realm.
            // A cleanup still to come releases the lease itself.
            if (entry.abandoned()) entry.draft.close();
        }
    };
    /** Drops the input at once: «Annulla» asks before calling it. */
    const discard = () => {
        if (saving.current || !entry?.isCurrent()) return false;
        try {
            entry.draft.discard();
            reopen();
            return true;
        } catch { if (entry.isCurrent()) void showAlert(INPUT_NOT_CANCELLED); return false; }
    };
    const removeCopy = async () => {
        await removeUnreadableInput(realm, error?.reason, () => !!realm.captureEditWitness()?.isCurrent());
        reopen();
    };
    /** Why nothing is open, with the only way out that can work. */
    const failure = failed ? {
        reopen, removeCopy: error?.reason instanceof UnreadableDeviceRecordError ? () => { void removeCopy(); } : undefined,
    } : null;
    return { entry, closing, failure, save, discard };
}

