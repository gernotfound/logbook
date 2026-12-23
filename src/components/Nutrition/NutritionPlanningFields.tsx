import type { InputHTMLAttributes } from 'react';
import type { useNutritionPlanning } from '../../hooks/useNutritionPlanning';

type NutritionPlanningFieldsProps = Pick<ReturnType<typeof useNutritionPlanning>,
    'planning' | 'avgMacrosCalc' | 'handleUpdateAvgMacros' | 'handleUpdateOnBoost'>;

interface PlanningNumberFieldProps extends InputHTMLAttributes<HTMLInputElement> {
    id: string;
    label: string;
    last?: boolean;
}

function PlanningNumberField({ id, label, last = false, ...input }: PlanningNumberFieldProps) {
    return (
        <div className="input-row flex-between" style={{ marginBottom: last ? '15px' : '10px' }}>
            <label htmlFor={id} style={{ color: 'var(--text-muted)' }}>{label}</label>
            <input {...input} id={id} type="number" onFocus={e => e.target.select()} style={{ width: '80px', textAlign: 'right' }} />
        </div>
    );
}

export function NutritionPlanningFields({ planning, avgMacrosCalc, handleUpdateAvgMacros, handleUpdateOnBoost }: NutritionPlanningFieldsProps) {
    return (
        <>
            {/* 1. MEDIA SETTIMANALE */}
            <div className="card" style={{ marginBottom: 0 }}>
                <h2 style={{marginTop: 0, marginBottom: '15px', color: 'var(--text-main)'}}>⚖️ Media settimanale desiderata</h2>
                    
                <PlanningNumberField id="nutrition-average-pro" label="Pro (g/kg)" min="0" step="0.1" value={planning.avgMacros?.proPerKg ?? ''} onChange={e => handleUpdateAvgMacros('proPerKg', e.target.value)} />
                <PlanningNumberField id="nutrition-average-carbs" label="Carbo (g/kg)" min="0" step="0.1" value={planning.avgMacros?.carbsPerKg ?? ''} onChange={e => handleUpdateAvgMacros('carbsPerKg', e.target.value)} />
                <PlanningNumberField id="nutrition-average-fat" label="Grassi (g/kg)" last min="0" step="0.1" value={planning.avgMacros?.fatPerKg ?? ''} onChange={e => handleUpdateAvgMacros('fatPerKg', e.target.value)} />

                <div style={{ display: 'flex', justifyContent: 'space-between', background: 'var(--surface-color)', padding: '10px', borderRadius: 'var(--radius-control)' }}>
                    <div style={{ textAlign: 'center' }}>
                        <div className="text-micro text-muted">PRO</div>
                        <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(avgMacrosCalc.proGrams)}g</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                        <div className="text-micro text-muted">CAR</div>
                        <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(avgMacrosCalc.carbsGrams)}g</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                        <div className="text-micro text-muted">GRA</div>
                        <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(avgMacrosCalc.fatGrams)}g</div>
                    </div>
                    <div className="text-micro text-muted">KCAL</div>
                    <div style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{Math.round(avgMacrosCalc.totalKcal)}</div>
                </div>
                    
                <div style={{ marginTop: '10px', textAlign: 'right', fontSize: 'var(--font-size-control)', color: 'var(--text-muted)' }}>
                    rapporto car/gra: <span style={{ fontWeight: 'bold', color: 'var(--text-main)' }}>{(avgMacrosCalc.fatGrams > 0 ? (avgMacrosCalc.carbsGrams / avgMacrosCalc.fatGrams).toFixed(2) : 0)}</span>
                </div>
            </div>

            {/* 2. VARIAZIONI GIORNI ON */}
            <div className="card" style={{ marginBottom: 0 }}>
                <h2 style={{marginTop: 0, marginBottom: '5px', color: 'var(--text-main)'}}>🚀 Variazioni giorni ON</h2>
                <p style={{ fontSize: 'var(--font-size-body)', color: 'var(--text-muted)', marginBottom: '15px' }}>Varia in percentuale i macro nei giorni di allenamento.</p>
                    
                <PlanningNumberField id="nutrition-on-pro" label="Variazione pro (%)" min="-100" step="1" value={planning.onBoost?.proPercent ?? ''} onChange={e => handleUpdateOnBoost('proPercent', e.target.value)} />
                <PlanningNumberField id="nutrition-on-carbs" label="Variazione carbo (%)" min="-100" step="1" value={planning.onBoost?.carbsPercent ?? ''} onChange={e => handleUpdateOnBoost('carbsPercent', e.target.value)} />
                <PlanningNumberField id="nutrition-on-fat" label="Variazione grassi (%)" last min="-100" step="1" value={planning.onBoost?.fatPercent ?? ''} onChange={e => handleUpdateOnBoost('fatPercent', e.target.value)} />
            </div>
        </>
    );
}
