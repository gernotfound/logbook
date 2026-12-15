/** One build-owned selection for the account UI. Keep P3 selected until the
 * P4 guest/lifecycle/rights and coordinated release gates are complete.
 * Never derive this from storage, cookies, URL, or failed readiness. Remove
 * this transition selector with the old account writer at cutover. */
export function accountFitnessProtocol(): 3 | 4 {
    return 3;
}
