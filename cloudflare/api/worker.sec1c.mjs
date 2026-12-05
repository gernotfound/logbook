// Explicit, opt-in build entrypoint for an authorized SEC-1C ceremony only.
// The normal Worker API Wrangler configuration continues to load worker.mjs.
export { default } from './worker.mjs';
export { Sec1cOperator } from './sec1c-operator-entrypoint.mjs';
