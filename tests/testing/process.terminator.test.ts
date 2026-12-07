import { jest } from "@jest/globals";

import type { WindowsProcess } from "../../src/testing/windows-process.snapshot.js";
import {
  getProcessTree,
  getSurvivingProcesses,
} from "../../src/testing/windows-process.snapshot.js";

const mockExecFileAsync = jest.fn<(...args: unknown[]) => Promise<unknown>>();

const mockGetWindowsProcessSnapshot =
  jest.fn<() => Promise<WindowsProcess[]>>();

jest.unstable_mockModule("node:util", () => ({
  promisify: () => mockExecFileAsync,
}));

jest.unstable_mockModule(
  "../../src/testing/windows-process.snapshot.js",
  () => ({
    getWindowsProcessSnapshot: mockGetWindowsProcessSnapshot,
    getProcessTree,
    getSurvivingProcesses,
  }),
);

const { terminateProcessTree } =
  await import("../../src/testing/process.terminator.js");

describe("Windows Process Termination", () => {
  const rootProcess: WindowsProcess = {
    processId: 1000,
    parentProcessId: 500,
    creationDate: "2026-12-02T10:00:00.0000000Z",
  };
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    "platform",
  )!;
  beforeEach(() => {
    jest.resetAllMocks();

    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", originalPlatformDescriptor);

    jest.restoreAllMocks();
  });

  it("should successfully terminate a process tree", async () => {
    mockGetWindowsProcessSnapshot.mockResolvedValueOnce([rootProcess]);

    mockExecFileAsync.mockResolvedValueOnce({
      stdout: "",
      stderr: "",
    });

    await expect(terminateProcessTree(1000)).resolves.toBeUndefined();

    expect(mockExecFileAsync).toHaveBeenCalledWith(
      "taskkill.exe",
      ["/PID", "1000", "/T", "/F"],
      {
        windowsHide: true,
        timeout: 5000,
      },
    );
  });

  it("should recover when taskkill fails but known processes have exited", async () => {
    mockGetWindowsProcessSnapshot
      .mockResolvedValueOnce([rootProcess])
      .mockResolvedValueOnce([]);

    mockExecFileAsync.mockRejectedValueOnce(
      Object.assign(new Error("Taskkill failed"), {
        code: 128,
      }),
    );

    await expect(terminateProcessTree(1000)).resolves.toBeUndefined();

    expect(mockGetWindowsProcessSnapshot).toHaveBeenCalledTimes(2);
  });

  it("should propagate the error when a known process survives", async () => {
    mockGetWindowsProcessSnapshot
      .mockResolvedValueOnce([rootProcess])
      .mockResolvedValueOnce([rootProcess]);

    const error = Object.assign(new Error("Taskkill failed"), { code: 128 });

    mockExecFileAsync.mockRejectedValueOnce(error);

    await expect(terminateProcessTree(1000)).rejects.toBe(error);
  });

  it("should reject when the initial process tree cannot be established", async () => {
    mockGetWindowsProcessSnapshot.mockResolvedValueOnce([]);

    await expect(terminateProcessTree(1000)).rejects.toThrow(
      "Could not establish process tree",
    );

    expect(mockExecFileAsync).not.toHaveBeenCalled();
  });

  it("should propagate taskkill execution timeouts", async () => {
    mockGetWindowsProcessSnapshot.mockResolvedValueOnce([rootProcess]);

    const error = Object.assign(new Error("Taskkill timed out"), {
      killed: true,
      signal: "SIGTERM",
    });

    mockExecFileAsync.mockRejectedValueOnce(error);

    await expect(terminateProcessTree(1000)).rejects.toBe(error);

    expect(mockGetWindowsProcessSnapshot).toHaveBeenCalledTimes(1);
  });

  it("should preserve termination and verification errors", async () => {
    const terminationError = Object.assign(new Error("Taskkill failed"), {
      code: 128,
    });

    const verificationError = new Error("Snapshot retrieval failed");

    mockGetWindowsProcessSnapshot
      .mockResolvedValueOnce([rootProcess])
      .mockRejectedValueOnce(verificationError);

    mockExecFileAsync.mockRejectedValueOnce(terminationError);

    await expect(terminateProcessTree(1000)).rejects.toMatchObject({
      message: "Could not verify Windows process termination",
      errors: [terminationError, verificationError],
    });
  });
  it("should recover when the root and all descendants have exited", async () => {
    const childProcess: WindowsProcess = {
      processId: 1001,
      parentProcessId: 1000,
      creationDate: "2026-12-02T10:01:00.0000000Z",
    };

    mockGetWindowsProcessSnapshot
      .mockResolvedValueOnce([rootProcess, childProcess])
      .mockResolvedValueOnce([]);

    mockExecFileAsync.mockRejectedValueOnce(
      Object.assign(new Error("Taskkill failed"), {
        code: 128,
      }),
    );

    await expect(terminateProcessTree(1000)).resolves.toBeUndefined();
  });

  it("should reject when a descendant survives after the root exits", async () => {
    const childProcess: WindowsProcess = {
      processId: 1001,
      parentProcessId: 1000,
      creationDate: "2026-12-02T10:01:00.0000000Z",
    };

    mockGetWindowsProcessSnapshot
      .mockResolvedValueOnce([rootProcess, childProcess])
      .mockResolvedValueOnce([childProcess]);

    const error = Object.assign(new Error("Taskkill failed"), { code: 128 });

    mockExecFileAsync.mockRejectedValueOnce(error);

    await expect(terminateProcessTree(1000)).rejects.toBe(error);
  });

  it("should not mistake a reused descendant PID for a surviving process", async () => {
    const childProcess: WindowsProcess = {
      processId: 1001,
      parentProcessId: 1000,
      creationDate: "2026-12-02T10:01:00.0000000Z",
    };

    const unrelatedProcess: WindowsProcess = {
      processId: 1001,
      parentProcessId: 800,
      creationDate: "2026-12-02T10:05:00.0000000Z",
    };

    mockGetWindowsProcessSnapshot
      .mockResolvedValueOnce([rootProcess, childProcess])
      .mockResolvedValueOnce([unrelatedProcess]);

    mockExecFileAsync.mockRejectedValueOnce(
      Object.assign(new Error("Taskkill failed"), {
        code: 128,
      }),
    );

    await expect(terminateProcessTree(1000)).resolves.toBeUndefined();
  });
});
