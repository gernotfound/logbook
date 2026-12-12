import type { ExportShareOptions, TrainingCycle, UserData, WorkoutRoutine } from '../types';

export const DEFAULT_SHARE_OPTIONS: Required<ExportShareOptions> = {
    exportLibrary: true,
    exportRoutines: true,
    exportTrainingCycles: true,
};

export function buildShareExportData(userData: UserData, options: ExportShareOptions = DEFAULT_SHARE_OPTIONS) {
    const library = userData.library ?? [];
    const routines = userData.routines ?? [];
    const trainingCycles = userData.trainingCycles ?? [];
    const libraryById = new Map(library.map(item => [item.id, item]));
    const routinesById = new Map(routines.map(item => [item.id, item]));
    const cyclesById = new Map(trainingCycles.map(item => [item.id, item]));
    const libraryIds = new Set<string>();
    const routineIds = new Set<string>();
    const cycleIds = new Set<string>();

    const addSelection = <T extends { id: string }>(
        selection: boolean | string[] | undefined,
        source: T[],
        sourceById: Map<string, T>,
        target: Set<string>,
    ) => {
        if (selection === true) {
            source.forEach(item => target.add(item.id));
            return;
        }
        if (Array.isArray(selection)) {
            selection.forEach(id => {
                if (sourceById.has(id)) target.add(id);
            });
        }
    };

    addSelection(options.exportTrainingCycles, trainingCycles, cyclesById, cycleIds);
    addSelection(options.exportRoutines, routines, routinesById, routineIds);
    addSelection(options.exportLibrary, library, libraryById, libraryIds);

    cycleIds.forEach(cycleId => {
        const cycle = cyclesById.get(cycleId);
        cycle?.routines.forEach(item => {
            if (routinesById.has(item.routineId)) routineIds.add(item.routineId);
        });
    });

    routineIds.forEach(routineId => {
        const routine = routinesById.get(routineId);
        routine?.exercises.forEach(item => {
            if (libraryById.has(item.exId)) libraryIds.add(item.exId);
        });
    });

    const finalLibrary = library.filter(item => libraryIds.has(item.id));
    const finalRoutines: WorkoutRoutine[] = routines
        .filter(item => routineIds.has(item.id))
        .map(item => ({
            ...item,
            exercises: item.exercises.filter(exercise => libraryIds.has(exercise.exId)),
        }));
    const finalCycles: TrainingCycle[] = trainingCycles
        .filter(item => cycleIds.has(item.id))
        .map(item => ({
            ...item,
            routines: item.routines.filter(routine => routineIds.has(routine.routineId)),
        }));

    return {
        library: finalLibrary,
        routines: finalRoutines,
        trainingCycles: finalCycles,
    };
}
