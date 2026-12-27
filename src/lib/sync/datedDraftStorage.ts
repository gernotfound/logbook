import { decodeDatedDraft, encodeDatedDraft } from './datedDraftRecord';
import { readDeviceValueStrict, writeDeviceValue } from './deviceStorage';

export type DatedDraftImage = { values: Record<string, string> | null; raw: string | null };

export function readDatedDraft(name: string, owner: string): DatedDraftImage {
    const raw = readDeviceValueStrict(name, owner);
    return { values: raw === null ? null : decodeDatedDraft(raw, owner), raw };
}

/**
 * One draft per form and day: with two tabs open, the last edit wins. A copy
 * that cannot be read is never replaced nor removed.
 */
export function writeDatedDraft(name: string, owner: string, values: Record<string, string> | null): string | null {
    readDatedDraft(name, owner);
    const raw = values === null ? null : encodeDatedDraft(owner, values);
    writeDeviceValue(name, raw, owner);
    return raw;
}
