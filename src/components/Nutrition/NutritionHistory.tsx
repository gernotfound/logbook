import React, { useState } from 'react';
import { Utensils } from 'lucide-react';
import { formatItalianDate } from '../../lib/utils/date';
import type { NutritionDay } from '../../types';
import { countLabel } from '../../lib/utils/displayText';

type NutritionHistoryEntry = Pick<NutritionDay, 'date' | 'kcal' | 'carbs' | 'pro' | 'fat' | 'isDayOn'> & {
    meals?: readonly unknown[];
    supplementsIntake?: readonly unknown[];
};

interface NutritionHistoryProps {
    nutritionHistory: ReadonlyArray<NutritionHistoryEntry>;
    onDayClick?: (dateStr: string) => void;
    visibleCount?: number;
    onShowMore?: () => void;
}

export const NUTRITION_HISTORY_PAGE_SIZE = 30;

const NutritionHistory: React.FC<NutritionHistoryProps> = ({ nutritionHistory, onDayClick, visibleCount, onShowMore }) => {
    const [localVisibleCount, setLocalVisibleCount] = useState(NUTRITION_HISTORY_PAGE_SIZE);
    const displayedCount = visibleCount ?? localVisibleCount;
    const visibleDays = nutritionHistory.slice(0, displayedCount);

    return (
        <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <h1 style={{margin: 0,color: 'var(--text-main)'}}>Storico pasti ({nutritionHistory.length})</h1>
            </div>
            <p style={{ fontSize: 'var(--font-size-body)', color: 'var(--text-muted)', marginBottom: '15px' }}>
                Tutti i pasti registrati, dal più recente al meno recente.
            </p>

            {nutritionHistory.length === 0 ? (
                <div className="card" style={{ textAlign: 'center', padding: '30px', color: 'var(--text-muted)' }}>
                    <Utensils size={32} aria-hidden="true" style={{ marginBottom: '10px' }} />
                    <p style={{ margin: 0 }}>Nessun pasto registrato finora.</p>
                </div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {visibleDays.map(day => (
                        <div 
                            key={`hist-nutr-${day.date}`} 
                            className="card clickable-card"
                            role={onDayClick ? 'button' : undefined}
                            tabIndex={onDayClick ? 0 : undefined}
                            aria-label={onDayClick ? `Apri il diario del ${formatItalianDate(day.date)}` : undefined}
                            onClick={onDayClick ? () => onDayClick(day.date) : undefined}
                            onKeyDown={onDayClick ? (event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault();
                                    onDayClick(day.date);
                                }
                            } : undefined}
                            style={{ 
                                padding: '15px', 
                                marginBottom: 0, 
                                display: 'flex', 
                                justifyContent: 'space-between', 
                                alignItems: 'center',
                                borderLeft: '1px solid var(--glass-border)',
                                cursor: onDayClick ? 'pointer' : 'default'
                            }}
                        >
                            <div style={{ width: '100%' }}>
                                <div style={{ fontWeight: 'bold', fontSize: 'var(--font-size-control)', color: 'var(--text-main)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    📅 {formatItalianDate(day.date)}
                                    <span style={{ fontSize: 'var(--font-size-meta)', opacity: 0.8 }}>
                                        {day.isDayOn === true ? '🔥 ON' : day.isDayOn === false ? '🛋️ OFF' : '— Non specificato'}
                                    </span>
                                </div>
                                
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface-light)', padding: '10px', borderRadius: 'var(--radius-control)' }}>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Kcal</div>
                                        <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(day.kcal || 0)}</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Pro</div>
                                        <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(day.pro || 0)}g</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Car</div>
                                        <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(day.carbs || 0)}g</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Gra</div>
                                        <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(day.fat || 0)}g</div>
                                    </div>
                                </div>

                                {day.meals && day.meals.length > 0 && (
                                    <div style={{ marginTop: '10px', fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                                        🍽️ {countLabel(day.meals.length, 'alimento inserito', 'alimenti inseriti')}
                                    </div>
                                )}
                                
                                {day.supplementsIntake && day.supplementsIntake.length > 0 && (
                                    <div style={{ marginTop: '6px', fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                                        💊 {day.supplementsIntake.length} integratori assunti
                                    </div>
                                )}
                            </div>
                        </div>
                    ))}
                    {displayedCount < nutritionHistory.length && (
                        <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ alignSelf: 'center' }}
                            onClick={() => onShowMore ? onShowMore() : setLocalVisibleCount(count => count + NUTRITION_HISTORY_PAGE_SIZE)}
                            aria-label={`Mostra altri giorni dello storico pasti (${nutritionHistory.length - displayedCount} rimanenti)`}
                        >
                            Mostra altri giorni
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

export default NutritionHistory;
