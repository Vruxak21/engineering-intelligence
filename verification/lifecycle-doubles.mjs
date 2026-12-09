// Loaded only by the isolated verification child. Production entry points stay intact.
import { registerHooks } from "node:module";
/** @type {Record<string, string>} */
const doubles = {
  "@local/database": `
    const finish = async name => {
      console.log(name);
      if (process.env.FAIL_COMPONENT === name) throw Error("controlled");
    };
    export const createInfrastructureDatabase = async () => ({
      checkDatabase: () => process.env.PROBE_MODE === "required" ? new Promise(() => {}) : true,
      checkPgVector: async () => true, checkWorkerHeartbeat: async () => true,
      upsertHeartbeat: async () => {}, invalidateHeartbeat: () => finish("heartbeat"),
      close: () => finish("database")
    });`,
  "@local/queue": `
    const close = async () => {
      console.log("queue");
      if (process.env.FAIL_COMPONENT === "queue") throw Error("controlled");
    };
    export const createQueueReadinessChecker = () => ({check: async () => true, close});
    export const createInfrastructureQueue = async () => ({registerSmokeWorker: async () => {}, close});`,
  "@local/ollama": `
    export const createOllamaAdapter = () => ({status: () => {
      console.log("ollama-probe");
      return new Promise(() => {});
    }});`,
};
registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(doubles, specifier))
      return { url: "data:text/javascript," + encodeURIComponent(doubles[specifier]), shortCircuit: true };
    return next(specifier, context);
  },
});
