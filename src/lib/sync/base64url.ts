/** Unpadded base64url codec for sealed payloads. It proves framing, never authenticity. */
export function encodeBase64url(bytes: Uint8Array): string {
    let binary = '';
    // apply() reads the typed array directly. Spreading it goes through the
    // iterator, several times slower on a multi-year archive.
    for (let index = 0; index < bytes.length; index += 16384) {
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 16384) as unknown as number[]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Returns null unless the value is the one canonical encoding of its bytes. */
export function decodeBase64url(value: string): Uint8Array | null {
    if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
    // With alphabet and length verified, only an incomplete last quantum can
    // carry noncanonical padding bits: re-encoding the rest would prove nothing.
    const tail = value.length % 4;
    if (tail && encodeBase64url(bytes.subarray(bytes.length - tail + 1)) !== value.slice(-tail)) return null;
    return bytes;
}
