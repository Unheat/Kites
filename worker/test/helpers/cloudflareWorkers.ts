/**
 * Minimal Node test stand-in for the runtime-provided `cloudflare:workers` module.
 *
 * The real DurableObject base wires storage, RPC and lifecycle hooks that the unit tests do not
 * need. Subclasses in production only read `ctx` and `env`, so this base supplies those.
 */
export class DurableObject<Env = unknown> {
  protected ctx: any;
  protected env: Env;

  constructor(ctx: any, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
