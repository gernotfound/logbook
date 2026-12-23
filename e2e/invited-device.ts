/** A device that already passed the invite page on this origin. */
export const invitedDevice = (origin: string) => ({
    cookies: [],
    origins: [{ origin: new URL(origin).origin, localStorage: [{ name: 'logbook_invite_entered', value: 'true' }] }],
});
