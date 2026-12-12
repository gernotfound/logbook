import { useId, type ReactNode } from 'react';
import { Footprints } from 'lucide-react';

const integerFormatter = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 0 });

export function ActivityStepsSection({ savedSteps, label, children }: {
    savedSteps?: number;
    label?: string;
    children: ReactNode;
}) {
    const titleId = useId();
    return (
        <section className="section-divider" aria-label={label} aria-labelledby={label ? undefined : titleId}>
            <div className="activity-heading-row">
                <div>
                    <h2 id={titleId}><Footprints size={20} aria-hidden="true" /> Attività quotidiana</h2>
                    <p>Registra i passi della giornata. I passi non vengono trattati come sinonimo di NEAT.</p>
                </div>
                {savedSteps !== undefined && <strong className="activity-saved-value">{integerFormatter.format(savedSteps)} passi</strong>}
            </div>
            {children}
        </section>
    );
}
