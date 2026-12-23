// The repository typechecks Cloudflare .mjs files without installing the full
// Workers type package. This local declaration covers only the named-entrypoint
// and Workflow runtime contracts verified against the Workers documentation.
declare module 'cloudflare:workers' {
  export abstract class WorkerEntrypoint {
    readonly env: Record<string, unknown>;
  }
  export abstract class WorkflowEntrypoint {
    readonly env: Record<string, unknown>;
  }
}
