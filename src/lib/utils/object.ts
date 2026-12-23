/**
 * Object manipulation and sanitization utilities for LogBook.
 */

/**
 * Checks if a value is a plain JavaScript object (created via {} or Object.create(null)).
 * Custom class instances, Dates, RegExps, Documenti FieldValues, DocumentReferences, etc.,
 * return false so their prototype and instance methods are preserved.
 */
export function isPlainObject(value: unknown): value is Record<string, any> {
    if (value === null || typeof value !== 'object') {
        return false;
    }
    const proto = Object.getPrototypeOf(value);
    return proto === null || proto === Object.prototype;
}

/**
 * Preserves dynamic keys as own enumerable data properties, without invoking
 * inherited setters such as "__proto__" on normal JavaScript objects.
 */
export function setOwnDataProperty<T>(target: Record<string, T>, key: string, value: T): void {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

/**
 * Omits undefined object fields and maps undefined array slots to null.
 * Rejects cycles; shared acyclic objects reuse their sanitized clone.
 * Non-plain values are left to the destination boundary to validate.
 */
export function sanitizeDocumentValues<T>(value: T): T {
    const active = new WeakSet<object>();
    const copies = new WeakMap<object, unknown>();

    const sanitize = (current: unknown): unknown => {
        if (current === null || typeof current !== 'object') return current;
        if (!Array.isArray(current) && !isPlainObject(current)) return current;

        if (active.has(current)) {
            throw new Error('Riferimento circolare nel documento');
        }
        const previous = copies.get(current);
        if (previous) return previous;

        const copy: Record<string, unknown> | unknown[] = Array.isArray(current)
            ? new Array(current.length)
            : {};
        copies.set(current, copy);
        active.add(current);
        try {
            if (Array.isArray(current)) {
                for (let i = 0; i < current.length; i++) {
                    (copy as unknown[])[i] = current[i] === undefined ? null : sanitize(current[i]);
                }
            } else {
                for (const key of Object.keys(current)) {
                    const member = (current as Record<string, unknown>)[key];
                    if (member !== undefined) {
                        setOwnDataProperty(copy as Record<string, unknown>, key, sanitize(member));
                    }
                }
            }
        } finally {
            active.delete(current);
        }
        return copy;
    };

    return sanitize(value) as T;
}

