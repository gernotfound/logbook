/**
 * True when the owner of acceptance `c` explicitly accepted one exact pair of
 * legal versions, first or later, for that same consent generation. It binds
 * the two current versions in this order: privacy, terms. A version cannot
 * contain the separator (see the VERSION checks of every caller).
 */
export const acceptedLegalVersionsSql = c => `(? || '/' || ?) IN (
  SELECT ${c}.privacy_version || '/' || ${c}.terms_version
  UNION ALL SELECT renewal.privacy_version || '/' || renewal.terms_version
  FROM health_legal_renewals renewal
  WHERE renewal.uid = ${c}.uid AND renewal.consent_revision = ${c}.consent_revision)`;
