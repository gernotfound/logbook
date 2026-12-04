// Shared input validation for immutable static catalog packages.
export function validateSeed(items, kind) {
    if (!Array.isArray(items) || !items.length) throw new Error(`${kind}: seed vuoto o non valido; nessuna scrittura consentita.`);
    const ids = new Set();
    for (const item of items) {
        if (!item || typeof item !== 'object' || !((typeof item.id === 'string' && item.id.trim()) || (typeof item.id === 'number' && Number.isFinite(item.id))) || typeof item.name !== 'string' || !item.name.trim()) throw new Error(`${kind}: ogni elemento richiede ID e nome validi.`);
        if (ids.has(String(item.id))) throw new Error(`${kind}: ID duplicato ${item.id}.`);
        ids.add(String(item.id));
        if (kind === 'foods' && ['kcal', 'pro', 'carbs', 'fat'].some(key => typeof item[key] !== 'number' || !Number.isFinite(item[key]) || item[key] < 0)) throw new Error('foods: macronutrienti non validi.');
    }
    // Match the static reader's bounded 800 KB document budget before packaging.
    if (Buffer.byteLength(JSON.stringify({ items }), 'utf8') > 800_000) throw new Error(`${kind}: documento troppo grande, occorre un formato paginato.`);
    return items;
}
