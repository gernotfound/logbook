/** One-way comparison of authenticated ciphertext or a random cloud key.
 * Never persist this evidence, send it over the network, or use it as a key.
 */
export async function archiveProofDigest(bytes: Uint8Array): Promise<string> {
    const copy = new Uint8Array(bytes);
    try {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy));
        return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    } finally { copy.fill(0); }
}
