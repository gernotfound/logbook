/** A device that already entered a code on this origin. */
export const invitedDevice = (origin: string) => ({
    cookies: [],
    origins: [{ origin: new URL(origin).origin, localStorage: [{ name: 'logbook_invite_entered', value: 'true' }] }],
});
