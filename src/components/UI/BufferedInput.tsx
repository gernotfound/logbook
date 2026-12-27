import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { draftRegistry } from '../../lib/utils/draftRegistry';
import { captureSession, isCurrentSession } from '../../lib/sync/session';
import { readDeviceValueStrict, writeDeviceValue } from '../../lib/sync/deviceStorage';
import { requiredUpdateRecoveryRegistry } from '../../lib/sync/requiredUpdateRecovery';
import { useAppStore } from '../../store/useAppStore';
import { BufferedWorkoutScope, DurableWorkoutEditScope } from './bufferedWorkoutScope';

interface BufferedInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
    /** Business recovery identity, distinct from the label/DOM ID when editors share a target. */
    recoveryId?: string;
    value: string | number | undefined;
    /** A returned promise keeps the draft until the save is confirmed; `false` means not saved. */
    onChange: (value: string) => void | Promise<boolean | void>;
}

function recoveryName(kind: 'input' | 'textarea', id: string | undefined, workoutId: string | null) {
    if (!id) return null;
    // A workout field never reads an unscoped record: it cannot establish which
    // workout produced its content, even when its owner and consent revision are known.
    return workoutId ? `draft:buffered:${kind}:${workoutId}:${id}`
        : `draft:buffered:${kind}:${id}`;
}

function isCurrentWorkoutScope(workoutId: string | null): boolean {
    // A keyed provider remounts on workout changes, but its old child's cleanup
    // must not flush pending text into the next workout's parent callback.
    return !workoutId || String(useAppStore.getState().localWorkout?.id ?? '') === workoutId;
}

function normalizeInputValue(value: string, type?: string, inputMode?: string) {
    return type === 'number' || inputMode === 'decimal' ? value.replace(',', '.') : value;
}

function blockBufferedPersistence(error: unknown): void {
    console.error('Persistenza bozza bufferizzata non disponibile:', error);
    useAppStore.setState({
        localPersistenceBlocked: true,
        syncHealth: 'failed',
        syncPresentation: 'normal',
        saveError: 'Una bozza del workout non è accessibile sul dispositivo. Riapri TheLogBook prima di continuare.',
    });
}

type InitialBufferedRecovery = {
    session: ReturnType<typeof captureSession> | null;
    key: string | null;
    recovered: string | null;
    error: unknown | null;
};

function createInitialRecovery(
    kind: 'input' | 'textarea', id: string | undefined, workoutId: string | null,
): InitialBufferedRecovery {
    // Preserve the owner captured on mount: a late edit must never rebind
    // another account's draft after the session changes.
    const key = recoveryName(kind, id, workoutId);
    try {
        const session = captureSession();
        return { session, key, recovered: key ? readDeviceValueStrict(key, session.owner) : null, error: null };
    } catch (error) {
        return { session: null, key, recovered: null, error };
    }
}

// Both field types enforce the same owner, consent, workout and recovery
// rules. Only their normalization/UI differs. There is one copy per field:
// with two tabs open the last edit wins, and neither tab is ever blocked.
function useBufferedEditorDraft(
    kind: 'input' | 'textarea',
    recoveryIdentity: string | undefined,
    workoutId: string | null,
    value: string | number | undefined,
    onChange: BufferedInputProps['onChange'],
    normalizeValue: (value: string) => string,
) {
    const [initialRecovery] = useState(() => createInitialRecovery(kind, recoveryIdentity, workoutId));
    const initialValue = initialRecovery.recovered ?? value ?? '';
    const [localValue, setLocalValue] = useState(initialValue);
    const recoveryKey = useRef(initialRecovery.key);
    const isDirty = useRef(initialRecovery.recovered !== null);
    // Recovered text may still need a parent commit, but it is already
    // durable: only a new keystroke requires another encrypted write.
    const needsDeviceWrite = useRef(false);
    const editSession = useRef(initialRecovery.session);
    const isFocused = useRef(false);
    const latestLocalValue = useRef(initialValue);
    const recoveryValue = useRef<string | null>(initialRecovery.recovered);
    // A draft typed in this editor is its to commit; one only found at mount
    // may still be edited, committed or cleared by the tab that typed it.
    const typedHere = useRef(false);
    const pendingSaves = useRef(0);

    useEffect(() => {
        if (initialRecovery.error) blockBufferedPersistence(initialRecovery.error);
    }, [initialRecovery.error]);

    const onChangeRef = useRef(onChange);
    const valueRef = useRef(value);
    const normalizeRef = useRef(normalizeValue);

    useLayoutEffect(() => {
        latestLocalValue.current = localValue;
        onChangeRef.current = onChange;
        valueRef.current = value;
        normalizeRef.current = normalizeValue;
    });

    const persistRecovery = useCallback(() => {
        if (!isDirty.current) return;
        const key = recoveryKey.current;
        const session = editSession.current;
        if (!key) throw new Error('Bozza volatile senza identificativo stabile.');
        if (!session || !isCurrentSession(session)) throw new Error('Sessione cambiata prima del recupero della bozza.');
        if (!isCurrentWorkoutScope(workoutId)) {
            throw new Error('Allenamento cambiato prima di salvare la bozza.');
        }
        const raw = String(latestLocalValue.current);
        if (useAppStore.getState().localPersistenceBlocked) {
            throw new Error('Persistenza delle bozze del workout bloccata.');
        }
        if (!needsDeviceWrite.current) {
            // Already durable: only prove that the copy can still be read.
            readDeviceValueStrict(key, session.owner);
            return;
        }
        writeDeviceValue(key, raw, session.owner);
        recoveryValue.current = raw;
        needsDeviceWrite.current = false;
    }, [workoutId]);

    // Sync from external value if not focused or dirty. A recovered value remains
    // visible until its parent confirms the same value, then its recovery key is cleared.
    useEffect(() => {
        if (recoveryValue.current !== null && !isDirty.current && pendingSaves.current === 0 && recoveryKey.current) {
            const recoveredNormalized = normalizeRef.current(recoveryValue.current);
            if (String(value ?? '') === recoveredNormalized) {
                try {
                    const session = editSession.current;
                    if (!session) throw new Error('Sessione iniziale della bozza non disponibile.');
                    if (!isCurrentSession(session) || !isCurrentWorkoutScope(workoutId)) {
                        throw new Error('Sessione workout cambiata prima della pulizia della bozza.');
                    }
                    // A copy typed later in another tab is not ours to remove.
                    if (readDeviceValueStrict(recoveryKey.current, session.owner) === recoveryValue.current) {
                        writeDeviceValue(recoveryKey.current, null, session.owner);
                    }
                    recoveryValue.current = null;
                } catch (error) {
                    blockBufferedPersistence(error);
                }
            }
        }
        if (!isFocused.current && !isDirty.current && recoveryValue.current === null) {
            setLocalValue(value ?? '');
            latestLocalValue.current = value ?? '';
        }
    }, [value, workoutId]);

    // The store shows an archive edit before it is on the device: only the
    // confirmed save may retire the draft, even if the field is gone by then.
    const retireAfterSave = useCallback((saving: Promise<boolean | void>, saved: string | null) => {
        pendingSaves.current += 1;
        void saving.catch(() => false).then(outcome => {
            pendingSaves.current -= 1;
            const key = recoveryKey.current;
            const session = editSession.current;
            // Newer text in this field owns the draft and follows its own save.
            if (!key || !session || !isCurrentSession(session) || recoveryValue.current !== saved) return;
            if (outcome === false) {
                isDirty.current = true;
                return;
            }
            if (readDeviceValueStrict(key, session.owner) === saved) writeDeviceValue(key, null, session.owner);
            recoveryValue.current = null;
        }).catch(blockBufferedPersistence);
    }, []);

    const flush = useCallback(() => {
        if (isDirty.current) {
            if (!isCurrentWorkoutScope(workoutId)) {
                // The source copy is already owner+workout scoped and is
                // preserved for recovery. Never mutate a different workout.
                isDirty.current = false;
                return;
            }
            const session = editSession.current;
            if (!session) throw new Error('Sessione della bozza non disponibile.');
            if (!isCurrentSession(session)) {
                isDirty.current = false;
                // A replaced guest session must not update the new one. A
                // consent transition, however, is a blocked recovery requiring an explicit warning.
                const current = captureSession();
                if (current.consentMarker !== session.consentMarker) {
                    throw new Error('Consenso modificato: bozza workout precedente conservata.');
                }
                return;
            }
            if (useAppStore.getState().localPersistenceBlocked) {
                throw new Error('Persistenza delle bozze del workout bloccata.');
            }
            if (recoveryKey.current) {
                const stored = readDeviceValueStrict(recoveryKey.current, session.owner);
                if (!typedHere.current && stored !== recoveryValue.current) {
                    isDirty.current = false;
                    recoveryValue.current = null;
                    setLocalValue(valueRef.current ?? '');
                    return;
                }
            }
            const finalVal = normalizeRef.current(String(latestLocalValue.current));
            const saving = onChangeRef.current(finalVal);
            isDirty.current = false;
            if (saving instanceof Promise) retireAfterSave(saving, recoveryValue.current);
        }
    }, [workoutId, retireAfterSave]);

    useEffect(() => {
        draftRegistry.register(flush);
        const unregisterRecovery = requiredUpdateRecoveryRegistry.register(persistRecovery);
        return () => {
            unregisterRecovery();
            draftRegistry.unregister(flush);
            try { flush(); }
            catch (error) { blockBufferedPersistence(error); }
        };
    }, [flush, persistRecovery]);

    const handleChange = (nextValue: string) => {
        setLocalValue(nextValue);
        latestLocalValue.current = nextValue;
        isDirty.current = true;
        needsDeviceWrite.current = true;
        typedHere.current = true;
        try {
            persistRecovery();
        } catch (error) {
            if (!recoveryKey.current || !editSession.current || !isCurrentSession(editSession.current)) {
                // Inputs without a stable key have always flushed to their
                // parent on blur/unmount, but cannot guarantee PWA reload.
                // Preserve that UI contract; the required-update capture
                // still rejects an unsaved device draft with no key.
                useAppStore.getState().setSaveError('Bozza non ancora protetta nello storage del dispositivo.');
            } else {
                blockBufferedPersistence(error);
            }
        }
    };

    const setFocused = useCallback((focused: boolean) => {
        isFocused.current = focused;
    }, []);

    return { localValue, handleChange, flush, setFocused, editSession };
}

const DraftBufferedInput = React.forwardRef<HTMLInputElement, BufferedInputProps>(
    ({ id, recoveryId, value, onChange, onBlur, onFocus, onKeyDown, type, inputMode, ...props }, ref) => {
        const workoutId = React.useContext(BufferedWorkoutScope);
        const { localValue, handleChange, flush, setFocused, editSession } = useBufferedEditorDraft(
            'input', recoveryId ?? id, workoutId, value, onChange,
            nextValue => normalizeInputValue(nextValue, type, inputMode),
        );

        const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
            setFocused(true);
            if (onFocus) onFocus(e);
        };

        const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
            setFocused(false);
            try {
                flush();
                if (!editSession.current || !isCurrentSession(editSession.current)
                    || !isCurrentWorkoutScope(workoutId)) return;
                if (onBlur) onBlur(e);
            } catch (error) {
                blockBufferedPersistence(error);
            }
        };

        const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter') {
                try {
                    flush();
                    if (!editSession.current || !isCurrentSession(editSession.current)
                    || !isCurrentWorkoutScope(workoutId)) return;
                    e.currentTarget.blur();
                } catch (error) {
                    blockBufferedPersistence(error);
                    return;
                }
            }
            if (onKeyDown) onKeyDown(e);
        };

        return (
            <input
                ref={ref}
                {...props}
                id={id}
                type={type}
                inputMode={inputMode}
                value={localValue}
                onChange={event => handleChange(event.target.value)}
                onFocus={handleFocus}
                onBlur={handleBlur}
                onKeyDown={handleKeyDown}
            />
        );
    }
);

export const BufferedInput = React.forwardRef<HTMLInputElement, BufferedInputProps>((props, ref) => {
    const capture = React.useContext(DurableWorkoutEditScope);
    if (!capture) return <DraftBufferedInput {...props} ref={ref} />;
    const { recoveryId: _id, value, onChange, onKeyDown, onBlur, ...attributes } = props;
    return <input {...attributes} ref={ref} value={value ?? ''}
        onChange={event => {
            if (capture()?.()) void onChange(normalizeInputValue(event.target.value, attributes.type, attributes.inputMode));
        }} onBlur={event => { if (capture()?.()) onBlur?.(event); }}
        onKeyDown={event => {
            if (!capture()?.()) return;
            if (event.key === 'Enter') event.currentTarget.blur();
            onKeyDown?.(event);
        }} />;
});

BufferedInput.displayName = 'BufferedInput';

interface BufferedTextareaProps extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> {
    value: string | number | undefined;
    onChange: (value: string) => void;
}

const DraftBufferedTextarea = React.forwardRef<HTMLTextAreaElement, BufferedTextareaProps>(
    ({ id, value, onChange, onBlur, onFocus, ...props }, ref) => {
        const workoutId = React.useContext(BufferedWorkoutScope);
        const { localValue, handleChange, flush, setFocused, editSession } = useBufferedEditorDraft(
            'textarea', id, workoutId, value, onChange, nextValue => nextValue,
        );

        const handleFocus = (e: React.FocusEvent<HTMLTextAreaElement>) => {
            setFocused(true);
            if (onFocus) onFocus(e);
        };

        const handleBlur = (e: React.FocusEvent<HTMLTextAreaElement>) => {
            setFocused(false);
            try {
                flush();
                if (!editSession.current || !isCurrentSession(editSession.current)
                    || !isCurrentWorkoutScope(workoutId)) return;
                if (onBlur) onBlur(e);
            } catch (error) {
                blockBufferedPersistence(error);
            }
        };

        return (
            <textarea
                ref={ref}
                {...props}
                id={id}
                value={localValue}
                onChange={event => handleChange(event.target.value)}
                onFocus={handleFocus}
                onBlur={handleBlur}
            />
        );
    }
);

export const BufferedTextarea = React.forwardRef<HTMLTextAreaElement, BufferedTextareaProps>((props, ref) => {
    const capture = React.useContext(DurableWorkoutEditScope);
    if (!capture) return <DraftBufferedTextarea {...props} ref={ref} />;
    const { value, onChange, onBlur, ...attributes } = props;
    return <textarea {...attributes} ref={ref} value={value ?? ''}
        onChange={event => { if (capture()?.()) void onChange(event.target.value); }}
        onBlur={event => { if (capture()?.()) onBlur?.(event); }} />;
});

BufferedTextarea.displayName = 'BufferedTextarea';
