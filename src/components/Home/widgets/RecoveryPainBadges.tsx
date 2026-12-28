import { PainBadge } from '../../UI/PainBadge';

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
                        <PainBadge key={mId} muscleId={mId} onRemove={() => onTogglePain(mId)} />
                    ))}
                </div>
            )}
        </div>
    );
}
