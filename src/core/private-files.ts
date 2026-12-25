import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import { AppError } from "./errors.js";
const exec = promisify(execFile);
export async function protect(filename: string, directory = false) {
  if (process.platform === "win32") {
    const user = [process.env.USERDOMAIN, os.userInfo().username]
      .filter(Boolean)
      .join("\\");
    try {
      await exec(
        "icacls.exe",
        [
          filename,
          "/inheritance:r",
          "/grant:r",
          user + ":" + (directory ? "(OI)(CI)F" : "F"),
        ],
        { windowsHide: true, timeout: 10000 },
      );
    } catch {
      throw new AppError(
        500,
        "FILE_PERMISSIONS",
        "无法限制实例或凭据文件的访问权限。",
      );
    }
  } else await fs.chmod(filename, directory ? 0o700 : 0o600);
}
