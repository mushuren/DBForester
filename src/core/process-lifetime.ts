// Some Windows children can retain inherited IPC handles after the owner exits.
export function watchParent(onExit: () => void): () => void {
  const parent = process.ppid;
  const timer = setInterval(() => {
    try { process.kill(parent, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") onExit(); }
  }, 1000);
  timer.unref();
  return () => clearInterval(timer);
}
