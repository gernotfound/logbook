// Named entrypoint, accessible only through a service binding explicitly
// targeting Sec1cOperator. The API default HTTP dispatcher never calls it.
import { WorkerEntrypoint } from 'cloudflare:workers';
import handler from './sec1c-operator-handler.mjs';

export class Sec1cOperator extends WorkerEntrypoint {
  async fetch(request) {
    return handler.fetch(request, this.env);
  }
}
