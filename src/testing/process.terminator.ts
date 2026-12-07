import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  getWindowsProcessSnapshot,
  getProcessTree,
  getSurvivingProcesses,
} from "./windows-process.snapshot.js";

const execFileAsync = promisify(execFile);

export async function terminateProcessTree(pid: number): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error("Invalid process ID");
  }

  if (process.platform === "win32") {
    const initialSnapshot = await getWindowsProcessSnapshot();
    const processTree = getProcessTree(pid, initialSnapshot);

    if (processTree.length === 0) {
      throw new Error(`Could not establish process tree for PID ${pid}`);
    }

    try {
      await execFileAsync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 5000,
      });
    } catch (error) {
      const executionError = error as NodeJS.ErrnoException & {
        killed?: boolean;
        signal?: string | null;
      };

      // Only attempt recovery from a normal non-zero exit.
      if (
        typeof executionError.code !== "number" ||
        executionError.killed ||
        executionError.signal
      ) {
        throw error;
      }

      let survivingProcesses;

      try {
        const currentSnapshot = await getWindowsProcessSnapshot();

        survivingProcesses = getSurvivingProcesses(
          processTree,
          currentSnapshot,
        );
      } catch (verificationError) {
        throw new AggregateError(
          [error, verificationError],
          "Could not verify Windows process termination",
        );
      }

      if (survivingProcesses.length > 0) {
        throw error;
      }

      // All previously identified processes have exited.
    }

    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw error;
    }
  }
}
