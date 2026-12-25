import { AppTabSchema, DataSubTabSchema, NutritionSubTabSchema, TrainingSubTabSchema } from './schema';
import { z } from './zod';

/** Fixed identifiers of the settings pages; `menu` is their list. */
const SettingsPageSchema = z.enum(['menu', 'account', 'privacy', 'data', 'application']);
export type SettingsPage = z.infer<typeof SettingsPageSchema>;

/** Static destinations only: no record IDs, dates, editors or authority. */
const DiaryNavigationSchema = z.strictObject({
    section: AppTabSchema,
    trainingTab: TrainingSubTabSchema,
    nutritionTab: NutritionSubTabSchema,
    lastDiaryTab: NutritionSubTabSchema.exclude(['planning']),
    dataTab: DataSubTabSchema,
    settings: SettingsPageSchema.nullable(),
});
export type KindeDiaryNavigation = z.infer<typeof DiaryNavigationSchema>;

const DiaryRouteSchema = z.strictObject({ scope: z.string(), navigation: DiaryNavigationSchema });
export type DiaryRoute = z.infer<typeof DiaryRouteSchema>;

// sessionStorage survives a reload of this tab only. Unlike localStorage it
// raises no event in other tabs, which would make them verify their session.
const DIARY_ROUTE_KEY = 'logbook:account-diary-route';
const GUEST_SETTINGS_KEY = 'logbook:guest-settings-page';

function read<T>(key: string, schema: z.ZodType<T>): T | null {
    try {
        const parsed = schema.safeParse(JSON.parse(window.sessionStorage.getItem(key) ?? 'null'));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

function write(key: string, value: unknown): void {
    try {
        if (value === null) window.sessionStorage.removeItem(key);
        else window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Without sessionStorage a reload starts from the Home.
    }
}

export const readDiaryRoute = () => read(DIARY_ROUTE_KEY, DiaryRouteSchema);
export const writeDiaryRoute = (route: DiaryRoute | null) => write(DIARY_ROUTE_KEY, route);
export const readGuestSettingsPage = () => read(GUEST_SETTINGS_KEY, SettingsPageSchema);
export const writeGuestSettingsPage = (page: SettingsPage | null) => write(GUEST_SETTINGS_KEY, page);
