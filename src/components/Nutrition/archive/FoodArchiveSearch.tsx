import React, { useRef } from 'react';
import { X } from 'lucide-react';

interface FoodArchiveSearchProps {
    searchQuery: string;
    setSearchQuery: (query: string) => void;
}

export const FoodArchiveSearch: React.FC<FoodArchiveSearchProps> = ({
    searchQuery,
    setSearchQuery
}) => {
    const inputRef = useRef<HTMLInputElement>(null);

    return (
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginTop: '10px' }}>
            <input 
                ref={inputRef}
                type="text" 
                placeholder="Cerca per nome o marca..." 
                aria-label="Cerca alimenti per nome o marca"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onFocus={e => e.target.select()}
                style={{ 
                    width: '100%', 
                    margin: 0, 
                    height: '44px', 
                    paddingLeft: '14px', 
                    paddingRight: searchQuery ? '56px' : '14px',
                    fontSize: '16px',
                    borderRadius: 'var(--radius-control)'
                }}
            />
            {searchQuery && (
                <button
                    type="button"
                    onClick={() => {
                        setSearchQuery('');
                        inputRef.current?.focus();
                    }}
                    className="btn-link"
                    style={{
                        position: 'absolute',
                        right: 0,
                        width: '44px',
                        height: '44px',
                        color: 'var(--text-muted)',
                        padding: 0,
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
    );
};
