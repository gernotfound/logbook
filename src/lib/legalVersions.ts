import type { LegalConsent } from '../types.js';

/**
 * Versioni correnti di Privacy e Termini pubblicati.
 * Le accettazioni di versioni diverse non autorizzano l'accesso fitness: la versione
 * cambia solo per modifiche sostanziali. Le altre incrementano la revisione nei testi
 * (criterio in .agents/rules/health-consent.md) e non richiedono una nuova accettazione.
 */
export const LEGAL_VERSIONS = {
  privacy: "2.5.0",
  terms: "2.5.0",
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
