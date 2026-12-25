import { Scale } from 'lucide-react';
import type { HomeViewState } from '../../../hooks/useHomeView';
import { formatDecimal } from '../../../lib/utils/displayText';

type BiometryBentoCardProps = Pick<Extract<HomeViewState, { loading: false }>,
    'weightStats' | 'lastRecordedWeight' | 'bf' | 'bfSource'>;

const BiometryBentoCard = ({ weightStats, lastRecordedWeight, bf, bfSource }: BiometryBentoCardProps) => {
    const delta = weightStats?.weightDelta;
    return (
        <section className="home-biometry">
            <h2 className="home-section-heading"><Scale size={22} aria-hidden="true" />Biometria</h2>
            <dl className="home-biometry-values">
                <div>
                    <dt>Ultimo peso</dt>
                    <dd>{lastRecordedWeight === null ? '--' : formatDecimal(lastRecordedWeight)}{lastRecordedWeight !== null && <span className="text-sm"> kg</span>}</dd>
                    {delta != null && delta !== 0 && <p className="text-sm home-muted">{delta > 0 ? '+' : ''}{formatDecimal(delta, 1, 1)} kg nel periodo</p>}
                    {weightStats?.latestWeeklyAverage != null && (
                        <p className="text-sm home-muted">
                            Media settimana: {formatDecimal(weightStats.latestWeeklyAverage, 1, 1)} kg · {weightStats.latestWeeklyCoverage?.recordedDays ?? 0}/{weightStats.latestWeeklyCoverage?.daysConsidered ?? 0} giorni registrati
                        </p>
                    )}
                </div>
                <div>
                    <dt>Massa grassa</dt>
                    <dd>{bf !== '--' ? `${formatDecimal(Number(bf), 1, 1)} %` : '--'}</dd>
                    {bf !== '--' && bfSource && <p className="text-sm home-muted">Fonte: {bfSource}</p>}
                </div>
            </dl>
        </section>
    );
};

export default BiometryBentoCard;
