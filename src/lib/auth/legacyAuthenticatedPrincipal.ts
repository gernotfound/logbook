// Minimal credential capability exposed only by the mounted legacy Auth provider.
// The public guest/Kinde shell must not depend on Firebase's User type.
export type LegacyAuthenticatedPrincipal = {
    readonly uid: string;
    readonly email?: string | null;
    getIdToken: (forceRefresh?: boolean) => Promise<string>;
};
