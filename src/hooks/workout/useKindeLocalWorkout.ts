import { useCallback, useEffect, useRef, useState } from 'react';
import { findKindeWorkoutGrant, type KindeWorkoutGrant } from '../../lib/auth/kindeWorkoutGrant';
import { KindeLocalWorkoutUnreadableError, openKindeLocalWorkout, type KindeLocalWorkout } from '../../lib/auth/kindeLocalWorkout';
import type { StoredWorkout } from '../../lib/auth/kindeCandidateWorkoutDraft';

type LocalWorkoutState =
    /** `closed`: this device may not show a workout now. `busy`: another tab holds it. */
    | { kind: 'checking' | 'closed' }
    | { kind: 'busy' | 'unreadable' | 'empty'; grant: KindeWorkoutGrant }
    /** `open` is editable; `finished` waits for its delivery and is not. */
    | { kind: 'open' | 'finished'; grant: KindeWorkoutGrant; stored: StoredWorkout };

/** The workout slot of this device. The lock is held only while a workout can
 * be edited, so that the delivery of a finished one can open the same slot. */
export function useKindeLocalWorkout() {
    const [state, setState] = useState<LocalWorkoutState>({ kind: 'checking' });
    const lease = useRef<{ grant: KindeWorkoutGrant; slot: KindeLocalWorkout; stored: StoredWorkout } | null>(null);
    const attempt = useRef(0);
    const left = useRef(false);
    const turn = useRef<Promise<unknown>>(Promise.resolve());

    /** One use of the slot at a time: this screen must not find it taken by itself. */
    const inTurn = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
        const next = turn.current.then(() => {
            if (left.current) throw new Error('Schermata della seduta chiusa.');
            return work();
        });
        turn.current = next.catch(() => {});
        return next;
    }, []);

    const release = useCallback(async () => {
        attempt.current += 1;
        const slot = lease.current?.slot;
        lease.current = null;
        await slot?.close();
    }, []);
    useEffect(() => {
        left.current = false;
        return () => {
            left.current = true;
            void release();
        };
    }, [release]);

    const hold = useCallback((grant: KindeWorkoutGrant, slot: KindeLocalWorkout, stored: StoredWorkout) => {
        lease.current = { grant, slot, stored };
        setState({ kind: 'open', grant, stored });
    }, []);

    /** Read the slot again. A workout already open on this screen is left alone. */
    const open = useCallback(() => inTurn(async () => {
        if (lease.current?.grant.isCurrent()) return;
        await release();
        const token = attempt.current;
        const current = () => attempt.current === token;
        const grant = await findKindeWorkoutGrant();
        if (!current()) return;
        if (!grant) { setState({ kind: 'closed' }); return; }
        let slot: KindeLocalWorkout;
        try { slot = await openKindeLocalWorkout(grant); }
        catch {
            if (current()) setState(grant.isCurrent() ? { kind: 'busy', grant } : { kind: 'closed' });
            return;
        }
        let next: LocalWorkoutState;
        try {
            const stored = slot.read();
            if (stored && !stored.closure && current()) { hold(grant, slot, stored); return; }
            next = stored ? { kind: 'finished', grant, stored } : { kind: 'empty', grant };
        } catch (error) {
            next = error instanceof KindeLocalWorkoutUnreadableError ? { kind: 'unreadable', grant } : { kind: 'closed' };
        }
        await slot.close();
        if (current()) setState(next);
    }).catch(() => {}), [inTurn, release, hold]);

    const close = useCallback(async () => {
        await release();
        setState({ kind: 'closed' });
    }, [release]);

    /** Take the empty slot for a new workout. */
    const begin = useCallback((grant: KindeWorkoutGrant, prepared: StoredWorkout) => inTurn(async () => {
        await release();
        const token = attempt.current;
        const slot = await openKindeLocalWorkout(grant);
        try {
            if (attempt.current !== token || slot.read()) throw new Error('Esiste già una seduta preparata.');
            hold(grant, slot, slot.write(prepared));
        } catch (error) {
            await slot.close();
            throw error;
        }
    }), [inTurn, release, hold]);

    const read = useCallback(() => lease.current?.grant.isCurrent() ? lease.current.stored : null, []);

    /** Synchronous: when it returns, the change survives a closed app. */
    const write = useCallback((updater: (stored: StoredWorkout) => StoredWorkout) => {
        const current = lease.current;
        if (!current) return false;
        if (!current.grant.isCurrent()) {
            // The access ended while editing: leave the editor instead of ignoring what is typed.
            void open();
            return false;
        }
        const next = updater(current.stored);
        if (next === current.stored) return false;
        hold(current.grant, current.slot, current.slot.write(next));
        return true;
    }, [hold, open]);

    /** End the editing. Without `closure` nothing has to reach the account. */
    const finish = useCallback((closure: ((stored: StoredWorkout, grant: KindeWorkoutGrant) => StoredWorkout) | null) => inTurn(async () => {
        const current = lease.current;
        if (!current?.grant.isCurrent()) {
            void open();
            throw new Error('Sessione della seduta cambiata.');
        }
        const stored = closure ? current.slot.write(closure(current.stored, current.grant)) : null;
        if (!stored) current.slot.discard();
        await release();
        setState(stored ? { kind: 'finished', grant: current.grant, stored } : { kind: 'empty', grant: current.grant });
        return stored ? { stored, grant: current.grant } : null;
    }), [inTurn, open, release]);

    /** The person gives up a copy that cannot be read or delivered. */
    const drop = useCallback(async (grant: KindeWorkoutGrant) => {
        await inTurn(async () => {
            const slot = await openKindeLocalWorkout(grant);
            try { slot.discard(); } finally { await slot.close(); }
        });
        await open();
    }, [inTurn, open]);

    return { state, inTurn, open, close, begin, read, write, finish, drop };
}
