const labels: Record<string, string> = {
    profile: 'Profilo', catalog: 'Schede, esercizi e catalogo personale', history: 'Allenamento nello storico',
    'workout-lifecycle': 'Sessione di allenamento', 'nutrition-planning': 'Pianificazione alimentare',
    'nutrition-day': 'Diario del giorno', meals: 'Pasti', measurements: 'Misurazioni', sleep: 'Sonno',
    steps: 'Passi', cardio: 'Attività cardio', supplements: 'Integratori', 'day-type': 'Tipo di giornata',
    height: 'Altezza', weight: 'Peso', bf: 'Massa grassa', waist: 'Vita', hip: 'Fianchi', neck: 'Collo',
    shoulders: 'Spalle', chest: 'Torace', biceps: 'Bicipiti', thighs: 'Cosce', calves: 'Polpacci',
    sleepHours: 'Ore di sonno', sleepDeep: 'Sonno profondo', sleepLight: 'Sonno leggero', sleepRem: 'Sonno REM',
    name: 'Nome', routineName: 'Scheda', date: 'Data', exercises: 'Esercizi', sets: 'Serie',
    activeWorkout: 'Allenamento attivo', activePains: 'Fastidi', library: 'Esercizi personali', routines: 'Schede',
    trainingCycles: 'Cicli', customFoods: 'Alimenti personali', supplementsIntake: 'Integratori assunti',
    nutritionPlanning: 'Piano alimentare', nutritionPlanningOrigin: 'Origine del piano',
    onDaysCount: 'Giorni ON', avgMacros: 'Macro medi', onBoost: 'Variazione giorni ON',
    onMacros: 'Macro giorni ON', offMacros: 'Macro giorni OFF', normocalorica: 'Normocalorica',
    carbsPerKg: 'Carboidrati per kg', proPerKg: 'Proteine per kg', fatPerKg: 'Grassi per kg',
    carbsPercent: 'Carboidrati %', proPercent: 'Proteine %', fatPercent: 'Grassi %',
    planning: 'Piano', origin: 'Origine', quantity: 'Quantità', meal: 'Pasto', baseQty: 'Porzione di riferimento',
    kcal: 'Calorie', pro: 'Proteine', carbs: 'Carboidrati', fat: 'Grassi', notes: 'Note', id: 'Identificativo',
};
export const fieldLabel = (key: string) => Object.hasOwn(labels, key) ? labels[key] : key.replace(/([a-z])([A-Z])/g, '$1 $2');
export const dateLabel = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('/') : value;
