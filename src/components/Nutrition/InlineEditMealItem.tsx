import { useId, useRef, useState } from 'react';
import { mealPortionChanges, mealPortionQuantity, mealPortionValues, type MealPortionInput } from '../../lib/nutrition/mealPortionDraft';
import { useConfirmedClose } from '../../hooks/useConfirmedClose';
import { getLoggedMealPortion } from '../../lib/nutrition/calculateLoggedMealTotals';
import { Pencil, Trash2, Save, X } from 'lucide-react';
import type { LoggedMealItem } from '../../types';

interface EditMealItemModalProps {
    item: LoggedMealItem;
    deviceDraft?: MealPortionInput;
    onClose: () => void;
    onSave: (changes: Pick<LoggedMealItem, 'id'> & Partial<Pick<LoggedMealItem, 'quantity' | 'meal'>>) => Promise<boolean>;
    onDelete: (itemId: string) => Promise<boolean>;
}

const MEAL_TYPES = ['Colazione', 'Pranzo', 'Cena', 'Spuntini'];

export default function EditMealItemModal({ item, onClose, onSave, onDelete, deviceDraft }: EditMealItemModalProps) {
    const inputId = useId();
    const [local, setLocal] = useState(() => mealPortionValues(item));
    const values = deviceDraft?.values ?? local;
    const { quantity, meal } = values;
    const change = (next: typeof values) => deviceDraft ? deviceDraft.write(next) : setLocal(next);
    const [saving, setSaving] = useState(false);
    const submitting = useRef(false);

    const parsedQty = mealPortionQuantity(quantity);
    const validQty = parsedQty !== null;
    const numQty = parsedQty ?? 0;
    const locked = saving || !!deviceDraft?.readOnly;
    const { ratio } = getLoggedMealPortion({ ...item, quantity: numQty });

    const currentKcal = Math.round((Number(item.kcal) || 0) * ratio);
    const currentCarbs = Math.round((Number(item.carbs) || 0) * ratio * 10) / 10;
    const currentPro = Math.round((Number(item.pro) || 0) * ratio * 10) / 10;
    const currentFat = Math.round((Number(item.fat) || 0) * ratio * 10) / 10;

    // The X leaves without saving; a confirmed save closes the form by itself.
    const original = mealPortionValues(item);
    const close = useConfirmedClose(onClose, () =>
        String(quantity) !== String(original.quantity) || meal !== original.meal);

    const submit = async (operation: () => Promise<boolean>) => {
        if (submitting.current || deviceDraft?.readOnly) return;
        submitting.current = true;
        setSaving(true);
        try {
            // Keep the editable draft mounted unless the device commit is acknowledged.
            if (await operation()) onClose();
        } catch (error) {
            console.error('Modifica del pasto non completata:', error);
        } finally {
            submitting.current = false;
            setSaving(false);
        }
    };

    const handleSave = () => {
        const changes = mealPortionChanges(item, values);
        if (changes) return submit(() => onSave(changes));
    };

    const handleDelete = () => submit(() => onDelete(item.id));

    return (
        <div 
            className="card"
            style={{
                border: '1px solid var(--primary-color)',
                padding: '15px',
                marginTop: '5px',
                marginBottom: '15px',
                animation: 'fadeSlideUp 0.2s ease'
            }}
            onClick={e => e.stopPropagation()}
        >
            <div className="flex-between mb-15 pb-10 border-b">
                <h2 style={{margin: 0, color: 'var(--text-main)'}}>
                    <Pencil size={16} aria-hidden="true" style={{marginRight: '6px'}} /> Modifica porzione
                </h2>
                <button 
                    type="button" 
                    className="btn-icon" 
                    onClick={() => { void close(); }}
                    disabled={saving}
                    aria-label="Chiudi modifica porzione"
                    style={{ color: 'var(--text-muted)' }}
                >
                    <X size={20} aria-hidden="true" />
                </button>
            </div>

            <div style={{ marginBottom: '15px' }}>
                <div style={{ fontWeight: 'bold', fontSize: 'var(--font-size-control)', color: 'var(--text-main)', marginBottom: '4px' }}>
                    {item.name}
                </div>
                {item.brand && (
                    <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                        {item.brand}
                    </div>
                )}
            </div>

            <div className="mb-15">
                <label className="text-muted text-xs block mb-4" htmlFor={`${inputId}-meal`}>Pasto</label>
                <select 
                    id={`${inputId}-meal`}
                    value={meal} 
                    onChange={e => change({ ...values, meal: e.target.value })}
                    disabled={locked}
                    style={{ marginBottom: 0 }}
                >
                    {MEAL_TYPES.map(mt => (
                        <option key={mt} value={mt}>{mt}</option>
                    ))}
                    <option value="quick">Aggiunta rapida</option>
                </select>
            </div>

            <div className="mb-15">
                <label className="text-muted text-xs block mb-4" htmlFor={`${inputId}-quantity`}>
                    Quantità ({item.unit || 'g'})
                </label>
                <input 
                    id={`${inputId}-quantity`}
                    type="number" 
                    step="1"
                    min="0"
                    value={quantity} 
                    onChange={e => change({ ...values, quantity: e.target.value })}
                    onFocus={e => e.target.select()}
                    disabled={locked}
                    aria-invalid={!validQty}
                    style={{ marginBottom: 0, fontSize: 'var(--font-size-section)', fontWeight: 'bold' }}
                    autoFocus
                />
            </div>

            {/* Macro Summary Preview */}
            <div 
                style={{
                    background: 'var(--surface-light)',
                    border: '1px solid var(--glass-border)',
                    borderRadius: 'var(--radius-control)',
                    padding: '12px',
                    marginBottom: '20px',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    textAlign: 'center',
                    gap: '6px'
                }}
            >
                <div>
                    <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)' }}>KCAL</div>
                    <div style={{ fontWeight: 'bold', color: 'var(--text-main)', fontSize: 'var(--font-size-body)' }}>{currentKcal}</div>
                </div>
                <div>
                    <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)' }}>PRO</div>
                    <div style={{ fontWeight: 'bold', color: 'var(--text-main)', fontSize: 'var(--font-size-body)' }}>{currentPro}g</div>
                </div>
                <div>
                    <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)' }}>CARBO</div>
                    <div style={{ fontWeight: 'bold', color: 'var(--text-main)', fontSize: 'var(--font-size-body)' }}>{currentCarbs}g</div>
                </div>
                <div>
                    <div style={{ fontSize: 'var(--font-size-micro)', color: 'var(--text-muted)' }}>GRASSI</div>
                    <div style={{ fontWeight: 'bold', color: 'var(--text-main)', fontSize: 'var(--font-size-body)' }}>{currentFat}g</div>
                </div>
            </div>

            <div className="flex gap-10">
                <button 
                    type="button" 
                    className="btn btn-danger" 
                    style={{ flex: '1 0 max-content', marginBottom: 0 }}
                    onClick={() => { void handleDelete(); }}
                    disabled={locked}
                >
                    <Trash2 size={16} aria-hidden="true" style={{marginRight: '6px'}} /> Rimuovi
                </button>
                <button 
                    type="button" 
                    className="btn btn-primary" 
                    style={{ flex: 2, marginBottom: 0 }}
                    onClick={() => { void handleSave(); }}
                    disabled={locked || !validQty}
                >
                    <Save size={16} aria-hidden="true" style={{marginRight: '6px'}} /> Salva
                </button>
            </div>
        </div>
    );
}
