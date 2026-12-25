import type { ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { Task } from "./store.js";

const tailLimit = 128 * 1024;
const fileLimit = 8 * 1024 * 1024;

function tail(text: string) {
  if (Buffer.byteLength(text) <= tailLimit) return text;
  const bytes = Buffer.from(text.slice(-tailLimit));
  let start = bytes.length - tailLimit;
  // Don't start the visible tail in the middle of a UTF-8 character.
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return bytes.toString("utf8", start);
}

export function warnIncompleteLog(task: Task) {
  const separator = task.log && !task.log.endsWith("\n") ? "\n" : "";
  task.log = tail(task.log + separator + "[执行日志未能完整保存]");
}

// A single task can run several workers (e.g. a GridFS regex download).
// Share the file budget, but never share a partial line between pipes.
export class ToolLog {
  private bytes = 0;
  private lastSave = 0;
  failed = false;

  constructor(
    private task: Task,
    private redact: (line: string) => string,
    private save: () => void,
  ) {}

  capture(worker: ChildProcess, filename: string) {
    let file: WriteStream | undefined;
    let closed: Promise<void> | undefined;
    const fail = () => {
      this.failed = true;
      file?.destroy();
    };
    if (!this.task.private_query && !this.failed) {
      try {
        const stream = createWriteStream(filename, { flags: "a", mode: 0o600 });
        file = stream;
        stream.on("error", fail);
        closed = new Promise<void>(resolve => stream.once("close", () => {
          if (!stream.writableFinished) this.failed = true;
          resolve();
        }));
      } catch {
        fail();
      }
    }

    const append = (line: string) => {
      try {
        const safe = this.redact(line);
        this.task.log = tail(this.task.log + safe);
        this.bytes += Buffer.byteLength(safe);
        if (file?.writable && !this.failed && this.bytes <= fileLimit) file.write(safe);
        if (Date.now() - this.lastSave > 250) {
          this.save();
          this.lastSave = Date.now();
        }
      } catch {
        // Never expose raw output or let a log callback terminate the server.
        fail();
      }
    };

    const read = (pipe: Readable | null) => {
      if (!pipe) return () => "";
      pipe.on("error", fail);
      if (this.task.private_query) {
        // Either pipe can echo a private query, including on a tool error.
        pipe.resume();
        return () => "";
      }
      const decoder = new StringDecoder("utf8");
      let line = "";
      let skipping = false;
      const accept = (chunk: Buffer) => {
        const parts = decoder.write(chunk).split("\n");
        let complete = "";
        for (const [index, part] of parts.entries()) {
          if (!skipping) {
            line += part;
            if (line.length > tailLimit) {
              complete += "[过长日志行已省略]\n";
              line = "";
              skipping = true;
            }
          }
          if (index < parts.length - 1) {
            if (!skipping) complete += line + "\n";
            line = "";
            skipping = false;
          }
        }
        if (complete) append(complete);
      };
      pipe.on("data", accept);
      return () => {
        pipe.off("data", accept);
        return skipping ? "" : line + decoder.end();
      };
    };

    const stdout = read(worker.stdout);
    const stderr = read(worker.stderr);
    return async () => {
      const out = stdout(), err = stderr();
      if (out) append(out + (err ? "\n" : ""));
      if (err) append(err);
      try {
        if (file && !file.destroyed) file.end();
      } catch {
        fail();
      }
      // Wait for the actual file handle to close, including on open/write error.
      await closed;
    };
  }
}
