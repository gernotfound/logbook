import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { createKindeErasureTargetCodec } from '../../cloudflare/jobs/kinde-erasure-target.mjs';
import { createKindeErasureTargetWriter } from '../../cloudflare/jobs/kinde-erasure-target-store.mjs';

const issuer = 'https://synthetic-kinde.example';
const key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(13), 'AES-GCM', false, ['encrypt', 'decrypt']);
const enroll = createKindeErasureTargetWriter(createKindeErasureTargetCodec({ issuer, keyId: 'fixture-v1', key }));

export const syntheticKindeOwner = subject => deriveKindeOwnerId(issuer, subject);

/** Public admission needs the erasure target written by the verified callback. */
export async function enrollSyntheticKindeOwner(db, subject) {
  await enroll(db, { uid: await syntheticKindeOwner(subject), subject, authEpoch: 1 });
}
