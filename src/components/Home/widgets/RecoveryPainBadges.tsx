import { getMuscleName } from '../../../lib/calc/workoutMuscleSearch';

interface RecoveryPainBadgesProps {
    activePains: string[];
    expanded: boolean;
    id: string;
    onTogglePain: (muscleId: string) => void;
}

export function RecoveryPainBadges({ activePains, expanded, id, onTogglePain }: RecoveryPainBadgesProps) {
    return (
        <div
            id={id}
            style={{
                overflow: 'hidden',
                transition: 'max-height 0.3s ease, opacity 0.3s ease, margin 0.3s ease',
                maxHeight: expanded && activePains.length > 0 ? '500px' : '0',
                opacity: expanded && activePains.length > 0 ? 1 : 0,
                visibility: expanded && activePains.length > 0 ? 'visible' : 'hidden',
                marginTop: expanded && activePains.length > 0 ? '5px' : '0',
                marginBottom: expanded && activePains.length > 0 ? '5px' : '0'
            }}
            aria-hidden={!expanded}
        >
            {activePains.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {activePains.map(mId => (
                        <span 
                            key={mId} 
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                background: 'var(--danger-soft)',
                                border: '1px solid var(--danger-color)',
                                color: 'var(--danger-color)',
                                padding: '4px 10px',
                                borderRadius: 'var(--radius-control)',
                                fontSize: 'var(--font-size-meta)',
                                fontWeight: 600
                            }}
                        >
                            {getMuscleName(mId)}
                            <button
                                type="button"
                                onClick={() => onTogglePain(mId)}
                                style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--danger-color)',
                                    fontWeight: 'bold',
                                    fontSize: 'var(--font-size-meta)',
                                    cursor: 'pointer',
                                    padding: '0 2px',
                                    minWidth: '44px',
                                    minHeight: '44px',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    lineHeight: 1
                                }}
                                aria-label={`Rimuovi dolore ${getMuscleName(mId)}`}
                            >
                                ✕
                            </button>
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}
