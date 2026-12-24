import { describe, it, expect } from 'vitest';
import { UserDataSchema } from '../schema';
import { assertCloudBusinessPreserved, CloudDataIntegrityError } from '../sync/cloudBusinessIntegrity';

describe('cloud business integrity after schema parsing', () => {
    it('blocks a lossy cloud root instead of accepting schema defaults', () => {
        const cloudRoot = {
            profile: { height: '180' },
            routines: 'malformed-non-array',
            library: [{ id: 'ex1', name: 'Cloud Exercise', muscles: null }],
        };
        const parsed = UserDataSchema.parse(cloudRoot);
        // Parsing alone can replace a collection with defaults. Real cloud
        // hydration must reject that loss rather than treating defaults as truth.
        expect(parsed.routines).toEqual([]);
        expect(() => assertCloudBusinessPreserved('', cloudRoot, parsed))
            .toThrow(CloudDataIntegrityError);
        expect(cloudRoot.routines).toBe('malformed-non-array');
        expect(cloudRoot.library[0].muscles).toBeNull();
    });
});
