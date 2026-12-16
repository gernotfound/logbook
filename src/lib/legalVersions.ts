import type { LegalConsent } from '../types.js';

/**
 * Identificativi correnti della fase di prova, non versioni definitive.
 * Le accettazioni di versioni diverse non autorizzano l'accesso fitness.
 */
export const LEGAL_VERSIONS = {
  privacy: "1.3.11-draft.1",
  terms: "1.2.7-draft.1",
} as const;


/**
 * Verifica se l'accettazione corrisponde alle versioni correnti.
 */
export function needsLegalUpdate(legalConsent: LegalConsent | undefined | null): boolean {
  if (!legalConsent) return true;
  return (
    legalConsent.privacyVersion !== LEGAL_VERSIONS.privacy ||
    legalConsent.termsVersion !== LEGAL_VERSIONS.terms ||
    !legalConsent.hasAcceptedHealthData ||
    !legalConsent.hasAcceptedTerms
  );
}
