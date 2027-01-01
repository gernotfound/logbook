import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import {
    KindeCandidateBoundaryError, observePinnedKindeFitnessAccess, readKindeCandidateAccess,
    reportKindeCandidateForegroundActivity, submitKindeHostedSignIn,
} from '../../../src/lib/auth/kindeCandidateClient';
import { acceptKindeCandidateRenewedConsent } from '../../../src/lib/auth/kindeCandidateConsent';
import { readKindeCandidateIdentity } from '../../../src/lib/auth/kindeCandidateIdentity';
import { prepareKindeCandidateRenewedDevice } from '../../../src/lib/auth/kindeCandidateRenewedDevice';

vi.mock('../../../src/lib/auth/kindeCandidateIdentity', () => ({ readKindeCandidateIdentity: vi.fn() }));
vi.mock(import('../../../src/lib/auth/kindeCandidateClient'), async importOriginal => ({
    ...await importOriginal(),
    readKindeCandidateAccess: vi.fn(), observePinnedKindeFitnessAccess: vi.fn(),
    reportKindeCandidateForegroundActivity: vi.fn(), submitKindeHostedSignIn: vi.fn(),
}));
vi.mock(import('../../../src/lib/auth/kindeCandidateConsent'), async importOriginal => ({
    ...await importOriginal(), acceptKindeCandidateRenewedConsent: vi.fn(),
}));
vi.mock('../../../src/lib/auth/kindeCandidateRenewedDevice', () => ({ prepareKindeCandidateRenewedDevice: vi.fn() }));

const identity = vi.mocked(readKindeCandidateIdentity);
const access = vi.mocked(readKindeCandidateAccess);
const activity = vi.mocked(reportKindeCandidateForegroundActivity);
const renewConsent = vi.mocked(acceptKindeCandidateRenewedConsent);
const renewDevice = vi.mocked(prepareKindeCandidateRenewedDevice);
const denied = () => new KindeCandidateBoundaryError(401);
const principal = (revision: number) => ({ uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1, healthConsentRevision: revision });
const signedIn = (revision: number) => identity.mockResolvedValue({ kind: 'email-verified', principal: { ...principal(revision), emailVerified: true } });
const legalConsent = { hasAcceptedTerms: true, hasAcceptedHealthData: true, acceptedAt: '2026-11-15T10:00:00.000Z', privacyVersion: '2.5.0', termsVersion: '2.5.0' };
const consented = (revision: number) => {
    signedIn(revision);
    access.mockResolvedValue({ kind: 'consent-confirmed', principal: principal(revision), legalConsent } as Awaited<ReturnType<typeof readKindeCandidateAccess>>);
};
const withdrawn = () => {
    signedIn(2);
    access.mockResolvedValue({ kind: 'consent-suspended', principal: principal(2), status: 'withdrawn' } as Awaited<ReturnType<typeof readKindeCandidateAccess>>);
};
let csrf: string;

beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    csrf = 'A'.repeat(43);
    vi.spyOn(document, 'cookie', 'get').mockImplementation(() => '__Host-logbook_csrf=' + csrf);
    vi.mocked(observePinnedKindeFitnessAccess).mockResolvedValue({ kind: 'changed' });
});

const mount = async (phase: string, options = {}) => {
    const { result } = renderHook(() => useKindeAccountSession({
        guestArchivePresent: false, identityOnly: false,
        candidatePreparationEnabled: true, candidateLifecycleEnabled: true, candidateActivityEnabled: true, ...options,
    }));
    await waitFor(() => expect(result.current.view.phase).toBe(phase));
    return result;
};
const run = async <T,>(action: () => Promise<T>) => {
    let result!: T;
    await act(async () => { result = await action(); });
    return result;
};

describe('a session that ends while it is being checked', () => {
    it('is recognised when consent is refused and the identity confirms it', async () => {
        identity.mockResolvedValueOnce({ kind: 'email-verified', principal: { ...principal(1), emailVerified: true } })
            .mockResolvedValueOnce({ kind: 'signed-out' });
        access.mockRejectedValueOnce(denied());
        const session = await mount('signed-out');
        expect(session.current.view).toMatchObject({ sessionEnded: true });
        expect(identity).toHaveBeenCalledTimes(2);
        expect(access).toHaveBeenCalledOnce();
    });

    it('is not declared ended if the identity is still valid', async () => {
        signedIn(1);
        access.mockRejectedValueOnce(denied());
        const session = await mount('unavailable');
        expect(session.current.view).toMatchObject({ allowLocalGuest: false });
    });

    it('is recognised when the consent read itself reports it', async () => {
        identity.mockResolvedValueOnce({ kind: 'email-verified', principal: { ...principal(1), emailVerified: true } })
            .mockResolvedValue({ kind: 'signed-out' });
        access.mockResolvedValue({ kind: 'signed-out' });
        const session = await mount('signed-out');
        expect(session.current.view).toMatchObject({ sessionEnded: true });
        expect(identity).toHaveBeenCalledTimes(2);
    });
});

describe('reporting that the account is in use', () => {
    it('sends one report for the open session, then waits', async () => {
        consented(1);
        activity.mockResolvedValue('recorded');
        const session = await mount('consent-confirmed');
        expect(await run(session.current.reportInteraction)).toBe('recorded');
        expect(await run(session.current.reportInteraction)).toBe('skipped');
        expect(activity).toHaveBeenCalledOnce();
        expect(activity.mock.calls[0][0]).toMatchObject({ expectedCsrfToken: csrf });
    });

    it('a refusal closes the screen only if the identity is really gone', async () => {
        consented(1);
        activity.mockRejectedValueOnce(denied());
        const valid = await mount('consent-confirmed');
        expect(await run(valid.current.reportInteraction)).toBe('unavailable');
        expect(valid.current.view.phase).toBe('consent-confirmed');

        activity.mockRejectedValueOnce(denied());
        const ended = await mount('consent-confirmed');
        identity.mockResolvedValue({ kind: 'signed-out' });
        expect(await run(ended.current.reportInteraction)).toBe('unavailable');
        expect(ended.current.view).toMatchObject({ phase: 'signed-out', sessionEnded: true });
    });

    it('sends nothing when it is switched off, signed out or the cookie has changed', async () => {
        consented(1);
        const off = await mount('consent-confirmed', { candidateActivityEnabled: false });
        expect(await run(off.current.reportInteraction)).toBe('skipped');
        const changed = await mount('consent-confirmed');
        csrf = 'B'.repeat(42) + 'A';
        expect(await run(changed.current.reportInteraction)).toBe('skipped');
        identity.mockResolvedValue({ kind: 'signed-out' });
        const out = await mount('signed-out');
        expect(await run(out.current.reportInteraction)).toBe('skipped');
        expect(activity).not.toHaveBeenCalled();
    });
});

describe('giving consent again after a withdrawal', () => {
    const decision = { confirmsOver18: true, acceptedTerms: true, acceptedHealthData: true } as const;

    it.each(['accepted', 'lost'])('sends it once and reads the account again when the answer is %s', async answer => {
        withdrawn();
        const session = await mount('consent-suspended');
        renewConsent.mockImplementationOnce(async () => {
            identity.mockResolvedValue({ kind: 'signed-out' });
            if (answer === 'lost') throw new KindeCandidateBoundaryError();
        });
        await run(() => session.current.acceptConsent(decision));
        expect(renewConsent).toHaveBeenCalledOnce();
        expect(renewConsent.mock.calls[0][0]).toMatchObject({ expectedOwner: principal(2), decision });
        expect(session.current.view).toMatchObject({ phase: 'signed-out', sessionEnded: true });
        expect(session.current.busy).toBe(false);
    });

    it.each(Object.keys(decision))('is never sent without %s', async missing => {
        withdrawn();
        const session = await mount('consent-suspended');
        await run(() => session.current.acceptConsent({ ...decision, [missing]: false } as unknown as typeof decision));
        expect(renewConsent).not.toHaveBeenCalled();
        expect(session.current.view.phase).toBe('consent-suspended');
    });
});

describe('preparing the device after a new consent', () => {
    it('passes on the explicit choice and reads the account again', async () => {
        consented(3);
        const session = await mount('consent-confirmed');
        const reads = identity.mock.calls.length;
        await run(() => session.current.prepareRenewedDevice(true));
        expect(renewDevice).toHaveBeenCalledOnce();
        expect(renewDevice.mock.calls[0][0]).toMatchObject({ confirmsRemoval: true, expected: principal(3) });
        expect(identity.mock.calls.length).toBeGreaterThan(reads);
        expect(session.current.view.phase).toBe('consent-confirmed');
    });

    it('is refused on a first consent, and in the identity-only entry', async () => {
        consented(1);
        const first = await mount('consent-confirmed');
        await run(() => expect(first.current.prepareRenewedDevice(true)).rejects.toThrow(KindeCandidateBoundaryError));
        consented(3);
        const identityOnly = await mount('identity-verified', { identityOnly: true });
        await run(() => expect(identityOnly.current.prepareRenewedDevice(true)).rejects.toThrow(KindeCandidateBoundaryError));
        expect(renewDevice).not.toHaveBeenCalled();
    });

    it('a session that ends meanwhile is not left open', async () => {
        consented(3);
        const session = await mount('consent-confirmed');
        renewDevice.mockImplementationOnce(async () => { identity.mockResolvedValue({ kind: 'signed-out' }); throw denied(); });
        await run(() => expect(session.current.prepareRenewedDevice(true)).rejects.toThrow(KindeCandidateBoundaryError));
        expect(session.current.view).toMatchObject({ phase: 'signed-out', sessionEnded: true });
    });
});

describe('signing in', () => {
    it('keeps the shortcut the person came from', async () => {
        identity.mockResolvedValue({ kind: 'signed-out' });
        const session = await mount('signed-out');
        act(() => session.current.signIn('login', 'nutrition'));
        expect(submitKindeHostedSignIn).toHaveBeenCalledExactlyOnceWith(document, expect.any(Function), 'login', 'nutrition');
    });

    it('starts one attempt however many times the button is pressed', async () => {
        identity.mockResolvedValue({ kind: 'signed-out' });
        const session = await mount('signed-out');
        const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
        act(() => { for (let press = 0; press < 20; press += 1) session.current.signIn(press % 2 ? 'register' : 'login'); });
        expect(submitKindeHostedSignIn).toHaveBeenCalledOnce();
        // The navigation never happened: the button works again.
        clock.mockReturnValue(6000);
        act(() => session.current.signIn());
        expect(submitKindeHostedSignIn).toHaveBeenCalledTimes(2);
        clock.mockRestore();
    });

    it('works at once after coming back from the sign-in page', async () => {
        identity.mockResolvedValue({ kind: 'signed-out' });
        const session = await mount('signed-out');
        act(() => session.current.signIn());
        await act(async () => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
        await waitFor(() => expect(session.current.view.phase).toBe('signed-out'));
        act(() => session.current.signIn());
        expect(submitKindeHostedSignIn).toHaveBeenCalledTimes(2);
    });

    it('stops on an old screen or a refused redirect', async () => {
        identity.mockResolvedValue({ kind: 'signed-out' });
        const stale = await mount('signed-out');
        csrf = 'B'.repeat(42) + 'A';
        act(() => stale.current.signIn());
        expect(submitKindeHostedSignIn).not.toHaveBeenCalled();
        expect(stale.current.view).toMatchObject({ phase: 'unavailable', allowLocalGuest: false });
        const refused = await mount('signed-out');
        vi.mocked(submitKindeHostedSignIn).mockImplementationOnce(() => { throw new KindeCandidateBoundaryError(); });
        act(() => refused.current.signIn());
        expect(refused.current.view.phase).toBe('unavailable');
    });
});

describe('coming back to the app with the diary open', () => {
    const returnToApp = () => act(async () => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
    async function open(verify: () => Promise<boolean>) {
        consented(1);
        const session = await mount('consent-confirmed');
        const observer = { view: session.current.view, retain: vi.fn(() => true), verify: vi.fn(verify) };
        act(() => { session.current.registerForegroundContinuity(observer); });
        identity.mockClear();
        return { session, observer, before: session.current.view };
    }

    it('keeps the same screen when the session is confirmed', async () => {
        const { session, observer, before } = await open(async () => true);
        await returnToApp();
        expect(observer.verify).toHaveBeenCalledOnce();
        expect(session.current.view).toBe(before);
        expect(identity).not.toHaveBeenCalled();
    });

    it.each([['no longer confirmed', async () => false], ['refused', async () => { throw denied(); }]])(
        'reads the account again when the session is %s', async (_case, verify) => {
            const { session, before } = await open(verify);
            identity.mockResolvedValue({ kind: 'signed-out' });
            await returnToApp();
            await waitFor(() => expect(session.current.view).toMatchObject({ phase: 'signed-out', sessionEnded: true }));
            expect(session.current.view.generation).toBeGreaterThan(before.generation);
        });

    it.each([[503, false], [429, true]])('closes the diary when the check fails with status %i', async (status, rateLimited) => {
        const { session } = await open(async () => { throw new KindeCandidateBoundaryError(status); });
        await returnToApp();
        expect(session.current.view).toMatchObject({ phase: 'unavailable', allowLocalGuest: false, rateLimited });
        expect(identity).not.toHaveBeenCalled();
    });

    it('ignores an answer that arrives after the cookie was replaced', async () => {
        let settle!: (retained: boolean) => void;
        const { session, before } = await open(() => new Promise(resolve => { settle = resolve; }));
        await returnToApp();
        csrf = 'B'.repeat(42) + 'A';
        identity.mockResolvedValue({ kind: 'signed-out' });
        await act(async () => { settle(true); });
        await waitFor(() => expect(session.current.view.phase).toBe('signed-out'));
        expect(session.current.view).not.toBe(before);
    });

    it('always reads the account again after the browser froze the page', async () => {
        const { session, observer, before } = await open(async () => true);
        await act(async () => { document.dispatchEvent(new Event('resume')); });
        await waitFor(() => expect(session.current.view.phase).toBe('consent-confirmed'));
        expect(session.current.view.generation).toBeGreaterThan(before.generation);
        expect(observer.verify).not.toHaveBeenCalled();
    });
});
