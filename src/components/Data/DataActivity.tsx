import { Save } from 'lucide-react';
import { ActivityStepsSection } from './activity/ActivityStepsSection';
import { useActivityTracking } from '../../hooks/useActivityTracking';
import { shiftDateString } from '../../lib/utils/date';
import DataDateNavigator from './DataDateNavigator';
import { ActivityOverview } from './activity/ActivityOverview';
import { ActivityCardioSection } from './activity/ActivityCardioSection';

export default function DataActivity() {
    const activity = useActivityTracking();
    const activeDate = activity.selectedDate;
    const isToday = activeDate === activity.today;
    const dateNavigationLocked = activity.editingCardioId !== null;

    const previousDay = () => activity.setSelectedDate(shiftDateString(activeDate, -1));
    const nextDay = () => { if (!isToday) activity.setSelectedDate(shiftDateString(activeDate, 1)); };

    return (
        <div className="activity-view data-page-grid">
            <DataDateNavigator
                date={activeDate}
                today={activity.today}
                onPrevious={previousDay}
                onNext={nextDay}
                onToday={() => activity.setSelectedDate(activity.today)}
                disabled={dateNavigationLocked}
                label="Giorno attività"
            />
            <ActivityOverview currentWeek={activity.currentWeek} trainingActivityContext={activity.trainingActivityContext} />

            <ActivityStepsSection savedSteps={activity.savedSteps}>
                <div className="activity-steps-form">
                    <label htmlFor="activity-steps">Passi</label>
                    <input
                        id="activity-steps"
                        type="number"
                        inputMode="numeric"
                        min="0"
                        step="1"
                        placeholder="Es. 9842"
                        value={activity.steps}
                        onChange={event => activity.setSteps(event.target.value)}
                    />
                    <button type="button" className="btn btn-primary activity-action" onClick={activity.saveSteps}><Save size={18} aria-hidden="true" /> Salva</button>
                    {activity.savedSteps !== undefined && (
                        <button type="button" className="btn activity-action" onClick={activity.clearSteps}>Rimuovi dato</button>
                    )}
                </div>
            </ActivityStepsSection>

            <ActivityCardioSection activity={activity} />
        </div>
    );
}
