import { useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../contexts/auth/useKindeCandidateFitnessLifecycle';

type State = ReturnType<typeof useKindeCandidateFitnessLifecycle>['state'];
type Snapshot = Extract<State, { phase: 'ready' }>['snapshot'];

/**
 * The editor opened on the verified snapshot. The page stays mounted during a
 * save, but every save releases all device leases and brings a new snapshot:
 * an editor left open closes with its own, and its draft stays on the device.
 */
export function useKindeSnapshotEditor<Editor>(state: State): [Editor | null, (editor: Editor | null) => void] {
    const snapshot: Snapshot | null = state.phase === 'ready' ? state.snapshot : null;
    const [opened, setOpened] = useState<{ snapshot: Snapshot; editor: Editor } | null>(null);
    return [
        opened && opened.snapshot === snapshot ? opened.editor : null,
        editor => setOpened(editor !== null && snapshot ? { snapshot, editor } : null),
    ];
}
