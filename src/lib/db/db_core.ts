export class SyncTimeoutError extends Error {
    constructor(message: string = "Timeout operazione documento") {
        super(message);
        this.name = "SyncTimeoutError";
    }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, errMsg = "Timeout operazione documento"): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SyncTimeoutError(errMsg)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
