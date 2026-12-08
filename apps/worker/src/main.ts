const keepAlive = setInterval(() => {}, 60_000);
let stopped = false;
function shutdown() {
  if (stopped) return;
  stopped = true;
  clearInterval(keepAlive);
  console.info(JSON.stringify({ service: "worker", event: "stopped" }));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
console.info(JSON.stringify({ service: "worker", event: "ready" }));
