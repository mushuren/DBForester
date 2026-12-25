// Loaded only by the isolated acceptance harness; no HTTP diagnostics are exposed.
const sample = () => {
  if (process.connected)
    process.send?.({
      type: "acceptance-memory",
      rss: process.memoryUsage.rss(),
    });
};
const timer = setInterval(sample, 100);
timer.unref();
sample();
