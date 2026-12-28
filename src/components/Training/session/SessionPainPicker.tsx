import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, X, Check, Plus, ChevronUp, ChevronDown } from 'lucide-react';
import MuscleModel from '../MuscleModel';
import { searchMuscles } from '../../../lib/calc/workoutMuscleSearch';
import { getPainMuscleColors } from '../../../lib/calc/muscleMapPresentation';
import { confirmPainRemoval } from '../../../hooks/confirmPainRemoval';
import { captureCurrentSessionCheck } from '../../../lib/sync/session';
import { DurableWorkoutEditScope } from '../../UI/bufferedWorkoutScope';
import { PainBadge } from '../../UI/PainBadge';

interface SessionPainPickerProps {
    pains: string[];
    onTogglePain?: (muscleId: string) => void;
    onSetPains?: (pains: string[]) => void;
}

export function SessionPainPicker({ pains, onTogglePain, onSetPains }: SessionPainPickerProps) {
    const [isDomsOpen, setIsDomsOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');

    const searchResults = useMemo(() => {
        if (!searchQuery.trim()) return [];
        return searchMuscles(searchQuery, 8);
    }, [searchQuery]);

    const activePainsSet = useMemo(() => new Set(pains), [pains]);

    // Another tab may change the pains, or the whole workout, while the question is open.
    const latestPains = useRef<string[] | null>(null);
    useEffect(() => {
        latestPains.current = pains;
        return () => { latestPains.current = null; };
    }, [pains]);

    const painColors = useMemo(() => getPainMuscleColors(pains), [pains]);

    const captureEdit = useContext(DurableWorkoutEditScope) ?? captureCurrentSessionCheck;

    const handleToggleMuscle = useCallback(async (muscleId: string) => {
        if (!muscleId || typeof muscleId !== 'string') return;
        if (activePainsSet.has(muscleId)) {
            const isCurrent = captureEdit();
            if (!isCurrent || !(await confirmPainRemoval(muscleId)) || !isCurrent()) return;
            // Toggling a pain already gone would add it back.
            if (!latestPains.current?.includes(muscleId)) return;
        }
        if (onTogglePain) {
            onTogglePain(muscleId);
        } else if (onSetPains) {
            const nextPains = activePainsSet.has(muscleId)
                ? (latestPains.current ?? pains).filter(p => p !== muscleId)
                : [...pains, muscleId];
            onSetPains(nextPains);
        }
    }, [onTogglePain, onSetPains, activePainsSet, pains, captureEdit]);

    return (
        <div style={{ margin: '20px 0', background: 'var(--surface-light)', borderRadius: 'var(--radius-card)', border: '1px solid var(--glass-border)', overflow: 'hidden' }}>
            <button
                type="button"
                onClick={() => setIsDomsOpen(prev => !prev)}
                className={`accordion-btn ${isDomsOpen ? 'expanded' : ''}`}
                aria-expanded={isDomsOpen}
                aria-controls="post-session-doms-panel"
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Activity size={18} aria-hidden="true" style={{ color: 'var(--danger-color)' }} />
                    <span>Dolori muscolari</span>
                    <span 
                        style={{
                            fontSize: 'var(--font-size-micro)',
                            padding: '2px 8px',
                            borderRadius: 'var(--radius-control)',
                            background: pains.length > 0 ? 'var(--danger-soft)' : 'var(--surface-color)',
                            color: pains.length > 0 ? 'var(--danger-color)' : 'var(--text-muted)',
                            border: pains.length > 0 ? '1px solid var(--danger-color)' : 'none'
                        }}
                    >
                        {pains.length > 0 ? `${pains.length} selezionati` : 'Opzionale'}
                    </span>
                </div>
                <span style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center' }}>
                    {isDomsOpen ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
                </span>
            </button>

            {isDomsOpen && (
                <div id="post-session-doms-panel" style={{ padding: '16px', borderTop: '1px solid var(--glass-border)' }}>
                    <p style={{ margin: '0 0 12px 0', fontSize: 'var(--font-size-body)', color: 'var(--text-muted)' }}>
                        Seleziona i muscoli doloranti dopo l&apos;allenamento. I dolori già attivi restano tali finché non li rimuovi esplicitamente dalla schermata Recupero.
                    </p>

                    <div style={{ position: 'relative', marginBottom: '12px' }}>
                        <input
                            type="text"
                            placeholder="Cerca muscolo dolorante..."
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            style={{
                                width: '100%',
                                margin: 0,
                                paddingRight: searchQuery ? '36px' : '14px',
                                fontSize: '16px',
                                boxSizing: 'border-box'
                            }}
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                className="btn-link"
                                style={{
                                    position: 'absolute',
                                    right: '8px',
                                    top: '50%',
                                    transform: 'translateY(-50%)',
                                    color: 'var(--text-muted)',
                                    padding: '4px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center'
                                }}
                                aria-label="Cancella ricerca"
                            >
                                <X size={16} aria-hidden="true" />
                            </button>
                        )}
                    </div>

                    {searchQuery.trim() && (
                        <div 
                            style={{ 
                                background: 'var(--surface-light)',
                                border: '1px solid var(--glass-border)',
                                borderRadius: 'var(--radius-control)',
                                padding: '6px',
                                marginBottom: '14px',
                                maxHeight: '180px',
                                overflowY: 'auto',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px'
                            }}
                        >
                            {searchResults.length === 0 ? (
                                <div style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-meta)', padding: '10px', textAlign: 'center' }}>
                                    Nessun muscolo trovato
                                </div>
                            ) : (
                                searchResults.map(m => {
                                    const isPain = activePainsSet.has(m.id);
                                    return (
                                        <button
                                            key={m.id}
                                            type="button"
                                            onClick={() => { void handleToggleMuscle(m.id); }}
                                            style={{
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                                width: '100%',
                                                padding: '8px 12px',
                                                borderRadius: 'var(--radius-control)',
                                                fontSize: 'var(--font-size-meta)',
                                                cursor: 'pointer',
                                                textAlign: 'left',
                                                background: isPain ? 'var(--danger-soft)' : 'var(--surface-light)',
                                                color: isPain ? 'var(--danger-color)' : 'var(--text-main)',
                                                border: isPain ? '1px solid var(--danger-color)' : '1px solid var(--glass-border)',
                                                transition: 'all 0.2s ease'
                                            }}
                                        >
                                            <span style={{ fontWeight: 600 }}>{m.name}</span>
                                            <span style={{ fontSize: 'var(--font-size-micro)', fontWeight: 600, color: isPain ? 'var(--danger-color)' : 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                {isPain ? <><Check size={14} aria-hidden="true" /> Dolorante</> : <><Plus size={14} aria-hidden="true" /> Aggiungi</>}
                                            </span>
                                        </button>
                                    );
                                })
                            )}
                        </div>
                    )}

                    {pains.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '14px' }}>
                            {pains.map(mId => (
                                <PainBadge key={mId} muscleId={mId} onRemove={() => { void handleToggleMuscle(mId); }} />
                            ))}
                        </div>
                    )}

                    <div style={{ maxWidth: '280px', margin: '0 auto' }}>
                        <MuscleModel 
                            muscleColors={painColors} 
                            interactive={true} 
                            onToggleMuscle={id => { void handleToggleMuscle(id); }} 
                        />
                    </div>
                </div>
            )}
        </div>
    );
}
