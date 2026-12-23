import { UserDataSchema } from '../schema';
import { rootDocument, type DocumentData } from './documentProjection';
import type { UserData } from '../../types';
import { assertHistoryMonthDocument, assertNutritionMonthDocument } from './monthlyIntegrity';

export function normalizeRemote(path: string, raw: DocumentData): DocumentData {
    if (path === '') {
        const root = rootDocument(UserDataSchema.parse(raw) as unknown as UserData);
        // A missing plan must not be promoted to a synthetic nested plan on retry.
        if (raw.nutritionPlanning === null || raw.nutritionPlanning === undefined) root.nutritionPlanning = null;
        return root;
    }
    if (path.startsWith('history_months/')) {
        const month = path.split('/')[1];
        assertHistoryMonthDocument(month, raw);
        const parsed = UserDataSchema.parse({ history: Object.values(raw) }) as unknown as UserData;
        return Object.fromEntries(Object.keys(raw).map((key, index) => [key, (parsed.history ?? [])[index]]));
    }
    const month = path.split('/')[1];
    assertNutritionMonthDocument(month, raw);
    const parsed = UserDataSchema.parse({ nutrition: raw }) as unknown as UserData;
    return parsed.nutrition as unknown as DocumentData;
}
