import { captureKindeCandidateSessionFence, type KindeCandidateAccess } from './kindeCandidateClient';

type Principal = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>['principal'];

// This volatile witness is only a comparison for a new, independently
// authorized editor. It carries no plaintext, editor handle or grant.
export function createKindeWorkoutResumeHint() {
    let saved: { principal: Principal; raw: string; sameSession: () => boolean } | null = null;
    const clear = () => { saved = null; };
    const keepScope = (principal: Principal | null) => {
        if (saved && (!principal || saved.principal.uid !== principal.uid
            || saved.principal.fenceEpoch !== principal.fenceEpoch
            || saved.principal.healthConsentRevision !== principal.healthConsentRevision
            || !saved.sameSession())) clear();
    };
    return {
        clear,
        keepScope,
        remember: (principal: Principal, raw: string | null) => {
            clear();
            if (raw === null) return;
            try {
                const fence = captureKindeCandidateSessionFence({ stillCurrent: () => true });
                saved = { principal: { ...principal }, raw, sameSession: fence.stillCurrent };
            } catch { /* Missing session witness prevents automatic recovery. */ }
        },
        take: (principal: Principal) => {
            keepScope(principal);
            const raw = saved?.raw ?? null;
            clear();
            return raw;
        },
    };
}
export type KindeWorkoutResumeHint = ReturnType<typeof createKindeWorkoutResumeHint>;
