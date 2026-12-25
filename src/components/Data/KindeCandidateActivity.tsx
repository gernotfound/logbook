import { useMemo, useRef, useState } from 'react';
import { AccountDataDateNavigation } from './AccountDataDateNavigation';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import { useLocalToday } from '../../hooks/useLocalToday';
import { captureActivitySteps } from '../../lib/activity';
import { computeWeeklyActivitySeries, computeWeeklyTrainingActivityContext } from '../../lib/calc/analytics';
import { getLatestUserWeight } from '../../lib/calc/workoutVolume';
import type { UserData } from '../../types';
import { ActivityOverview } from './activity/ActivityOverview';
import { KindeCandidateCardio } from './KindeCandidateCardio';
import { KindeCandidateSteps } from './KindeCandidateSteps';
import './data.css';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Editor = 'steps' | 'cardio';
export type ActivityEditorAccess = {
    disabled: boolean;
    claim: () => boolean;
    release: () => void;
};

export function KindeCandidateActivity({ realm }: { realm: Realm }) {
    const today = useLocalToday();
    const [selected, setSelected] = useState<string | null>(null);
    if (realm.state.phase !== 'ready') return null;
    const date = selected ?? today;
    return <ActivityDay key={date} realm={realm} data={realm.state.snapshot.data}
        date={date} today={today} select={setSelected} />;
}

function ActivityDay({ realm, data, date, today, select }: {
    realm: Realm;
    data: UserData;
    date: string;
    today: string;
    select: (date: string) => void;
}) {
    // Held at once, before the render, and only for the data it was claimed on: a save frees it.
    const active = useRef<{ editor: Editor; data: UserData } | null>(null);
    const held = () => active.current?.data === data;
    const [locked, setLocked] = useKindeSnapshotEditor<Editor>(realm.state);
    const access = (editor: Editor): ActivityEditorAccess => ({
        disabled: !date || date > today || (locked !== null && locked !== editor),
        claim: () => {
            if (!date || date > today || held()) return false;
            active.current = { editor, data };
            setLocked(editor);
            return true;
        },
        release: () => {
            if (active.current?.editor !== editor) return;
            active.current = null;
            setLocked(null);
        },
    });
    const { nutrition, history, library } = data;
    const overview = useMemo(() => {
        const days = nutrition ?? {};
        return {
            currentWeek: computeWeeklyActivitySeries(days, 1, today).points[0],
            trainingActivityContext: computeWeeklyTrainingActivityContext(
                history ?? [], days, library ?? [], getLatestUserWeight(days), 8, today,
            ),
        };
    }, [nutrition, history, library, today]);
    const day = nutrition?.[date];

    return (
        <section className="kinde-candidate-activity" aria-label="Attività account">
            <div className="activity-view data-page-grid">
                <AccountDataDateNavigation date={date} today={today} label="Navigazione data attività"
                    inputLabel="Giorno attività" disabled={locked !== null}
                    onChange={value => { if (!held()) select(value); }} />
                <ActivityOverview {...overview} />
                <KindeCandidateSteps realm={realm} date={date} saved={captureActivitySteps(day)} access={access('steps')} />
                <KindeCandidateCardio realm={realm} date={date} sessions={day?.cardioSessions} access={access('cardio')} />
            </div>
        </section>
    );
}
