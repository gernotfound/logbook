import { useSyncExternalStore } from 'react';

function subscribe(notify: () => void) {
    window.addEventListener('online', notify);
    window.addEventListener('offline', notify);
    return () => {
        window.removeEventListener('online', notify);
        window.removeEventListener('offline', notify);
    };
}

/** Only `false` is certain: a connected device may still not reach the server. */
export const useOnline = () => useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
