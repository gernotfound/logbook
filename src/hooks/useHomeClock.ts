import { useEffect, useState } from 'react';

const HOME_CLOCK_REFRESH_MS = 60 * 1000;

/** Keep recent-muscle exposure bounded by wall time without impure render reads. */
export function useHomeClock(isActive = true): number {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (!isActive) return;
        let timeoutId: ReturnType<typeof setTimeout> | null = null;
        let immediateId: ReturnType<typeof setTimeout> | null = null;
        let active = true;

        const scheduleNextRefresh = () => {
            if (!active || document.visibilityState !== 'visible') return;
            timeoutId = setTimeout(() => {
                if (!active || document.visibilityState !== 'visible') return;
                setNow(Date.now());
                scheduleNextRefresh();
            }, HOME_CLOCK_REFRESH_MS);
        };

        const handleVisibilityChange = () => {
            if (timeoutId) clearTimeout(timeoutId);
            timeoutId = null;
            if (document.visibilityState === 'visible') {
                setNow(Date.now());
                scheduleNextRefresh();
            }
        };

        if (document.visibilityState === 'visible') {
            immediateId = setTimeout(() => {
                if (active) setNow(Date.now());
            }, 0);
            scheduleNextRefresh();
        }
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            active = false;
            if (timeoutId) clearTimeout(timeoutId);
            if (immediateId) clearTimeout(immediateId);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [isActive]);

    return now;
}
