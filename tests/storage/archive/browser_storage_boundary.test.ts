import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BrowserStorageError,
    readBrowserValueStrict,
    writeBrowserJson,
    writeBrowserValue,
} from '../../../src/lib/sync/browserStorage';
import { readDeviceValueStrict, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { storageOwner } from '../../../src/lib/sync/session';
import { localStorageMock } from '../../setup';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

const OWNER = 'guest';
const storageFailure = () => { throw new DOMException('blocked', 'SecurityError'); };

describe('browser storage boundary', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('exposes critical storage read failures without treating them as an absent key', () => {
        localStorageMock.getItem.mockImplementationOnce(storageFailure);
        expect(() => readBrowserValueStrict('critical')).toThrow(BrowserStorageError);
    });

    it('does not report a critical write as successful when storage rejects it', () => {
        localStorageMock.setItem.mockImplementationOnce(() => {
            throw new DOMException('full', 'QuotaExceededError');
        });

        expect(() => writeBrowserValue('critical', 'value')).toThrow(BrowserStorageError);
    });

    it('contains JSON serialization failures inside the same storage contract', () => {
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;

        expect(() => writeBrowserJson('cyclic', cyclic)).toThrow(BrowserStorageError);
    });

    it.each([
        { label: 'undefined', value: undefined },
        { label: 'function', value: () => 'not JSON' },
        { label: 'symbol', value: Symbol('not JSON') },
        { label: 'custom toJSON returning undefined', value: { toJSON: () => undefined } },
    ])('preserves the stored value when $label has no JSON representation', ({ value }) => {
        const key = 'json-value';
        const original = '{"preserved":true}';
        localStorage.setItem(key, original);
        const writesBefore = localStorageMock.setItem.mock.calls.length;

        expect(() => writeBrowserJson(key, value)).toThrow(BrowserStorageError);
        expect(localStorageMock.setItem).toHaveBeenCalledTimes(writesBefore);
        expect(localStorage.getItem(key)).toBe(original);
    });

    it('fails closed instead of guessing the storage owner when ownership markers are unreadable', () => {
        localStorageMock.getItem.mockImplementationOnce(storageFailure);

        expect(() => storageOwner()).toThrow(BrowserStorageError);
    });

    it('fails closed when the owner cannot be resolved for a device-critical read', () => {
        localStorageMock.getItem.mockImplementationOnce(storageFailure);

        expect(() => readDeviceValueStrict('workout')).toThrow(BrowserStorageError);
    });

    it('wraps encrypted device-storage write and remove failures in BrowserStorageError', async () => {
        await prepareUnlockedTestArchive(OWNER);
        localStorageMock.setItem.mockImplementationOnce(() => {
            throw new DOMException('full', 'QuotaExceededError');
        });
        expect(() => writeDeviceValue('workout', '{}', OWNER)).toThrow(BrowserStorageError);

        localStorageMock.removeItem.mockImplementationOnce(storageFailure);
        expect(() => writeDeviceValue('workout', null, OWNER)).toThrow(BrowserStorageError);
    });

    it.each([
        { kind: 'plaintext legacy draft', original: '{"weight":"75"}' },
        { kind: 'orphaned sealed legacy draft', original: 'tlb-sealed:v1:unreadable-original' },
    ])('preserves a $kind when the pre-vault target read temporarily fails', ({ original }) => {
        const name = 'draft:measurement:2026-10-20';
        const key = 'logbook:v2:' + OWNER + ':' + name;
        for (const next of ['{"weight":"76"}', null]) {
            localStorage.setItem(key, original);
            const priorSetCalls = localStorageMock.setItem.mock.calls.length;
            const priorRemoveCalls = localStorageMock.removeItem.mock.calls.length;
            const originalGet = localStorageMock.getItem.getMockImplementation();
            if (!originalGet) throw new Error('Missing localStorage mock implementation');
            let failed = false;
            localStorageMock.getItem.mockImplementation((readKey: string) => {
                if (!failed && readKey === key) {
                    failed = true;
                    throw new DOMException('read unavailable', 'SecurityError');
                }
                return originalGet(readKey);
            });
            try {
                expect(() => writeDeviceValue(name, next, OWNER)).toThrow(BrowserStorageError);
                expect(failed).toBe(true);
                expect(localStorageMock.setItem).toHaveBeenCalledTimes(priorSetCalls);
                expect(localStorageMock.removeItem).toHaveBeenCalledTimes(priorRemoveCalls);
            } finally {
                localStorageMock.getItem.mockImplementation(originalGet);
            }
            expect(localStorage.getItem(key)).toBe(original);
        }
    });
});
