import { X } from 'lucide-react';
import { getMuscleName } from '../../lib/calc/muscleNames';

/** A sore muscle with the X that removes it; the padding keeps name and X at the same distance from the borders. */
export function PainBadge({ muscleId, onRemove }: { muscleId: string; onRemove: () => void }) {
    const name = getMuscleName(muscleId);
    return (
        <span
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                background: 'var(--danger-soft)',
                border: '1px solid var(--danger-color)',
                color: 'var(--danger-color)',
                paddingLeft: '15px',
                borderRadius: 'var(--radius-control)',
                fontSize: 'var(--font-size-meta)',
                fontWeight: 600
            }}
        >
            {name}
            <button
                type="button"
                onClick={onRemove}
                style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'inherit',
                    cursor: 'pointer',
                    padding: 0,
                    width: '44px',
                    minHeight: '44px',
                    flexShrink: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                }}
                aria-label={`Rimuovi dolore ${name}`}
            >
                <X size={14} aria-hidden="true" />
            </button>
        </span>
    );
}
