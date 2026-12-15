import sandboxWorker from "./okx-live-execution-monitor-sandbox.js";

export default {
  async fetch(request, env, ctx) {
    return sandboxWorker.fetch(request, env, ctx);
  }
};
