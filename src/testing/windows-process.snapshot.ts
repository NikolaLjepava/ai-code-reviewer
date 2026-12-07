import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface WindowsProcess {
  processId: number;
  parentProcessId: number;
  creationDate: string | null;
}

export function parseWindowsProcessSnapshot(stdout: string): WindowsProcess[] {
  const data: unknown = JSON.parse(stdout);

  if (!Array.isArray(data)) {
    throw new Error("Invalid Windows process snapshot");
  }

  const seenPids = new Set<number>();

  return data.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("Invalid Windows process entry");
    }

    const process = entry as Record<string, unknown>;

    const pid = process.ProcessId;
    const parentPid = process.ParentProcessId;
    const creationDate = process.CreationDate;

    if (
      typeof pid !== "number" ||
      !Number.isSafeInteger(pid) ||
      pid < 0 ||
      typeof parentPid !== "number" ||
      !Number.isSafeInteger(parentPid) ||
      parentPid < 0 ||
      (creationDate !== null &&
        (typeof creationDate !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(creationDate) ||
          !Number.isFinite(Date.parse(creationDate))))
    ) {
      throw new Error("Invalid Windows process entry");
    }

    if (seenPids.has(pid)) {
      throw new Error(`Duplicate process ID: ${pid}`);
    }

    seenPids.add(pid);

    return {
      processId: pid,
      parentProcessId: parentPid,
      creationDate,
    };
  });
}

export async function getWindowsProcessSnapshot(): Promise<WindowsProcess[]> {
  const command = `
  $ErrorActionPreference = 'Stop'

  $processes = @(Get-CimInstance Win32_Process |
    Select-Object ProcessId, ParentProcessId,
      @{Name='CreationDate'; Expression={
        if ($_.CreationDate) {
          $_.CreationDate.ToUniversalTime().ToString('o')
        }
      }})

  ConvertTo-Json -InputObject $processes -Compress
`;

  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );

  return parseWindowsProcessSnapshot(stdout);
}

export function getProcessTree(
  rootPid: number,
  processes: WindowsProcess[],
): WindowsProcess[] {
  const root = processes.find((process) => process.processId === rootPid);

  if (!root) {
    return [];
  }

  const tree: WindowsProcess[] = [];
  const visited = new Set<number>();
  const pending: WindowsProcess[] = [root];

  while (pending.length > 0) {
    const current = pending.pop();

    if (!current || visited.has(current.processId)) {
      continue;
    }

    visited.add(current.processId);
    tree.push(current);

    const children = processes.filter((process) => {
      if (
        process.parentProcessId !== current.processId ||
        process.processId === current.processId
      ) {
        return false;
      }

      if (process.creationDate === null || current.creationDate === null) {
        throw new Error(
          `Could not verify parent relationship for PID ${process.processId}`,
        );
      }

      return process.creationDate >= current.creationDate;
    });

    pending.push(...children);
  }

  return tree;
}

export function isSameProcess(
  original: WindowsProcess,
  current: WindowsProcess,
): boolean {
  return (
    original.processId === current.processId &&
    original.creationDate !== null &&
    current.creationDate !== null &&
    original.creationDate === current.creationDate
  );
}

export function getSurvivingProcesses(
  originalProcesses: WindowsProcess[],
  currentProcesses: WindowsProcess[],
): WindowsProcess[] {
  const currentByPid = new Map(
    currentProcesses.map((process) => [process.processId, process]),
  );

  return originalProcesses.filter((original) => {
    const current = currentByPid.get(original.processId);

    if (!current) {
      return false;
    }

    if (original.creationDate === null || current.creationDate === null) {
      throw new Error(
        `Could not verify process identity for PID ${original.processId}`,
      );
    }

    return isSameProcess(original, current);
  });
}
