// The repository typechecks Cloudflare .mjs files without installing the full
// Workers type package. This local declaration covers only the named-entrypoint
// runtime contract verified against the Workers RPC documentation.
declare module 'cloudflare:workers' {
  export abstract class WorkerEntrypoint {
    readonly env: Record<string, unknown>;
  }
}
