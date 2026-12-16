export class SyncTimeoutError extends Error {
    constructor(message: string = "Timeout della sincronizzazione") {
        super(message);
        this.name = "SyncTimeoutError";
    }
}
