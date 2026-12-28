import { useRef, useState } from 'react';
import { Pencil, Plus, Save } from 'lucide-react';
import { calculateCustomFoodKcal } from '../../lib/nutrition/calculateCustomFoodKcal';
import type { CustomFoodDraft } from '../../lib/nutrition/customFoodDraft';

interface CustomFoodFormProps {
    cfData: CustomFoodDraft;
    setCfData: (data: CustomFoodDraft) => void;
    saveCustomFood: () => Promise<void | boolean>;
    showCustomModal: boolean;
    setShowCustomModal: (show: boolean) => void;
    isEditing?: boolean;
    /** Resolves to `false` when the person chose to keep writing. */
    onCancel?: () => Promise<boolean>;
}

function macroKcal({ carbs, pro, fat }: CustomFoodDraft): number | '' {
    return [carbs, pro, fat].some(value => String(value ?? '').trim()) ? calculateCustomFoodKcal(carbs, pro, fat) : '';
}

export default function CustomFoodForm({ 
    cfData, 
    setCfData, 
    saveCustomFood, 
    showCustomModal, 
    setShowCustomModal,
    isEditing = false,
    onCancel
}: CustomFoodFormProps) {
    const [saving, setSaving] = useState(false);
    const submitting = useRef(false);
    /** Calories typed by hand in this form: they stay even while they happen to match the macros. */
    const typedKcal = useRef<string | null>(null);

    if (!showCustomModal) return null;

    const handleSave = async () => {
        if (submitting.current) return;
        submitting.current = true;
        setSaving(true);
        try {
            // One user action must commit at most one new food ID, even on rapid taps.
            if (await saveCustomFood() !== false) typedKcal.current = null;
        } catch (error) {
            console.error('Salvataggio alimento non completato:', error);
        } finally {
            submitting.current = false;
            setSaving(false);
        }
    };

    const handleCancel = async () => {
        if (!onCancel) setShowCustomModal(false);
        else if (!(await onCancel())) return;
        typedKcal.current = null;
    };

    // Calories follow the macros until they are written by hand; emptying the field brings the calculation back.
    const handleMacroChange = (field: 'carbs' | 'pro' | 'fat', value: string) => {
        const updated = { ...cfData, [field]: value };
        const kcal = String(cfData.kcal ?? '');
        const written = kcal !== '' && (kcal === typedKcal.current || Number(kcal) !== macroKcal(cfData));
        setCfData(written ? updated : { ...updated, kcal: macroKcal(updated) });
    };

    const handleKcalChange = (value: string) => {
        typedKcal.current = value || null;
        setCfData({ ...cfData, kcal: value });
    };

    const handleKcalBlur = () => {
        const calculated = macroKcal(cfData);
        if (String(cfData.kcal ?? '') === '' && calculated !== '') setCfData({ ...cfData, kcal: calculated });
    };

    return (
        <div style={{ marginTop: '15px', paddingTop: '15px', borderTop: '1px solid var(--glass-border)' }}>
            <h3 style={{color: 'var(--text-main)', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px'}}>
                {isEditing ? <><Pencil size={20} aria-hidden="true" /> Modifica alimento</> : <><Plus size={20} aria-hidden="true" /> Nuovo alimento personalizzato</>}
            </h3>
            
            <div style={{ marginBottom: '10px' }}>
                <label className="text-muted text-xs block mb-4" htmlFor="cf-name">Nome alimento *</label>
                <input 
                    disabled={saving}
                    id="cf-name" 
                    type="text" 
                    placeholder="es. Petto di pollo, Fiocchi di latte..." 
                    value={cfData.name || ''} 
                    onChange={e => setCfData({...cfData, name: e.target.value})} 
                    onFocus={e => e.target.select()}
                    style={{ marginBottom: '8px', fontSize: '16px' }} 
                />
                <label className="text-muted text-xs block mb-4" htmlFor="cf-brand">Marca (opzionale)</label>
                <input 
                    disabled={saving}
                    id="cf-brand" 
                    type="text" 
                    placeholder="es. MyProtein, AIA, Coop..." 
                    value={cfData.brand || ''} 
                    onChange={e => setCfData({...cfData, brand: e.target.value})} 
                    onFocus={e => e.target.select()}
                    style={{ marginBottom: '8px', fontSize: '16px' }} 
                />
            </div>
            
            <div className="input-row" style={{ marginBottom: '10px' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="text-muted text-xs block mb-4" htmlFor="cf-unit">Unità di misura</label>
                    <select 
                    id="cf-unit"
                    disabled={saving}
                        value={cfData.unit || 'g'} 
                        onChange={e => setCfData({...cfData, unit: e.target.value})} 
                        style={{ width: '100%', marginBottom: 0, fontSize: '16px' }}
                    >
                        <option value="g">Grammi (g)</option>
                        <option value="ml">Millilitri (ml)</option>
                        <option value="pezzo">A pezzo / unità</option>
                    </select>
                </div>
                {cfData.unit === 'pezzo' && (
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <label className="text-muted text-xs block mb-4" htmlFor="cf-piece-weight">Peso 1 pezzo (g) (obbligatorio)</label>
                        <input 
                    disabled={saving}
                            id="cf-piece-weight" 
                            type="number" 
                            inputMode="decimal"
                            placeholder="es. 60" 
                            value={cfData.pieceWeight || ''} 
                            onChange={e => setCfData({...cfData, pieceWeight: e.target.value})} 
                            onFocus={e => e.target.select()}
                            style={{ marginBottom: 0, fontSize: '16px' }} 
                        />
                    </div>
                )}
            </div>

            <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)', marginBottom: '8px' }}>
                Valori per {cfData.baseQty ?? 100} {cfData.unit !== 'pezzo' ? (cfData.unit || 'g') : 'g'}:
            </div>
            
            <div className="input-row" style={{ marginBottom: '15px' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="text-muted text-xs block mb-4" htmlFor="cf-kcal">Kcal</label>
                    <input 
                    disabled={saving}
                        id="cf-kcal" 
                        type="number" 
                        inputMode="decimal"
                        placeholder="0" 
                        value={cfData.kcal ?? ''} 
                        onChange={e => handleKcalChange(e.target.value)} 
                        onBlur={handleKcalBlur}
                        onFocus={e => e.target.select()}
                        style={{ marginBottom: 0, fontSize: '16px' }} 
                    />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="text-muted text-xs block mb-4" htmlFor="cf-pro">Pro (g)</label>
                    <input 
                    disabled={saving}
                        id="cf-pro" 
                        type="number" 
                        inputMode="decimal"
                        step="0.1"
                        placeholder="0" 
                        value={cfData.pro ?? ''} 
                        onChange={e => handleMacroChange('pro', e.target.value)} 
                        onFocus={e => e.target.select()}
                        style={{ marginBottom: 0, fontSize: '16px' }} 
                    />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="text-muted text-xs block mb-4" htmlFor="cf-carbs">Carbo (g)</label>
                    <input 
                    disabled={saving}
                        id="cf-carbs" 
                        type="number" 
                        inputMode="decimal"
                        step="0.1"
                        placeholder="0" 
                        value={cfData.carbs ?? ''} 
                        onChange={e => handleMacroChange('carbs', e.target.value)} 
                        onFocus={e => e.target.select()}
                        style={{ marginBottom: 0, fontSize: '16px' }} 
                    />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="text-muted text-xs block mb-4" htmlFor="cf-fat">Grassi (g)</label>
                    <input 
                    disabled={saving}
                        id="cf-fat" 
                        type="number" 
                        inputMode="decimal"
                        step="0.1"
                        placeholder="0" 
                        value={cfData.fat ?? ''} 
                        onChange={e => handleMacroChange('fat', e.target.value)} 
                        onFocus={e => e.target.select()}
                        style={{ marginBottom: 0, fontSize: '16px' }} 
                    />
                </div>
            </div>

            <div className="flex gap-10">
                <button 
                    type="button"
                    className="btn-link flex-1" 
                    onClick={handleCancel}
                    disabled={saving}
                >
                    Annulla
                </button>
                <button 
                    type="button"
                    className="btn btn-primary flex-2" 
                    style={{ marginBottom: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }} 
                    onClick={() => { void handleSave(); }}
                    disabled={saving}
                >
                    <Save size={18} aria-hidden="true" /> {isEditing ? 'Salva modifiche' : 'Salva alimento'}
                </button>
            </div>
        </div>
    );
}
