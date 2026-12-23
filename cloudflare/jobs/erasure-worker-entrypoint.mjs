// Deployed entry point of the private erasure Worker. The Workflow class needs
// the Workers runtime module, so the scheduled handler stays testable in Node.
// There is still no fetch handler: only the Cloudflare account can start it.
import { WorkflowEntrypoint } from 'cloudflare:workers';
import scheduledHandler from './health-erasure-worker.mjs';
import { runInviteCodes } from './invite-codes-operator.mjs';
import { runOperatorErasure } from './kinde-operator-erasure.mjs';

export class OperatorAccountErasure extends WorkflowEntrypoint {
  async run(event, step) {
    return runOperatorErasure(event, step, this.env);
  }
}

export class OperatorInviteCodes extends WorkflowEntrypoint {
  async run(event, step) {
    return runInviteCodes(event, step, this.env);
  }
}

export default scheduledHandler;
