import {
  getProcessTree,
  isSameProcess,
  getSurvivingProcesses,
  parseWindowsProcessSnapshot,
} from "../../src/testing/windows-process.snapshot.js";

import type { WindowsProcess } from "../../src/testing/windows-process.snapshot.js";

describe("Windows Process Tree", () => {
  const creationDate = "2026-12-02T10:00:00.000Z";

  const processes: WindowsProcess[] = [
    { processId: 1000, parentProcessId: 500, creationDate },
    { processId: 1001, parentProcessId: 1000, creationDate },
    { processId: 1002, parentProcessId: 1001, creationDate },
    { processId: 1003, parentProcessId: 1001, creationDate },
    { processId: 1004, parentProcessId: 1002, creationDate },
    { processId: 2000, parentProcessId: 500, creationDate },
  ];

  it("should discover all descendants of a process", () => {
    const result = getProcessTree(1000, processes);

    expect(result.map((process) => process.processId).sort()).toEqual([
      1000, 1001, 1002, 1003, 1004,
    ]);
  });

  it("should exclude unrelated processes", () => {
    const result = getProcessTree(1000, processes);

    expect(result.some((process) => process.processId === 2000)).toBe(false);
  });

  it("should return an empty array when the root does not exist", () => {
    expect(getProcessTree(9999, processes)).toEqual([]);
  });

  it("should return only the root when it has no descendants", () => {
    expect(getProcessTree(2000, processes)).toEqual([processes[5]]);
  });

  it("should handle circular process relationships", () => {
    const circularProcesses: WindowsProcess[] = [
      { processId: 1000, parentProcessId: 1001, creationDate },
      { processId: 1001, parentProcessId: 1000, creationDate },
    ];

    expect(getProcessTree(1000, circularProcesses)).toHaveLength(2);
  });
  it("should exclude children with stale parent PID relationships", () => {
    const processes: WindowsProcess[] = [
      {
        processId: 1000,
        parentProcessId: 500,
        creationDate: "2026-12-02T10:05:00.000Z",
      },
      {
        processId: 1001,
        parentProcessId: 1000,
        creationDate: "2026-12-02T10:01:00.000Z",
      },
    ];

    expect(getProcessTree(1000, processes)).toEqual([processes[0]]);
  });

  it("should include children created after their parent", () => {
    const processes: WindowsProcess[] = [
      {
        processId: 1000,
        parentProcessId: 500,
        creationDate: "2026-12-02T10:00:00.000Z",
      },
      {
        processId: 1001,
        parentProcessId: 1000,
        creationDate: "2026-12-02T10:01:00.000Z",
      },
    ];

    expect(getProcessTree(1000, processes)).toEqual(processes);
  });

  it("should reject unverifiable parent relationships", () => {
    const processes: WindowsProcess[] = [
      {
        processId: 1000,
        parentProcessId: 500,
        creationDate: "2026-12-02T10:00:00.000Z",
      },
      {
        processId: 1001,
        parentProcessId: 1000,
        creationDate: null,
      },
    ];

    expect(() => getProcessTree(1000, processes)).toThrow(
      "Could not verify parent relationship",
    );
  });
});

describe("Windows Process Identity", () => {
  const original: WindowsProcess = {
    processId: 1000,
    parentProcessId: 500,
    creationDate: "2026-12-02T10:00:00.000Z",
  };

  it("should identify the same process", () => {
    expect(isSameProcess(original, { ...original })).toBe(true);
  });

  it("should distinguish different process IDs", () => {
    expect(
      isSameProcess(original, {
        ...original,
        processId: 2000,
      }),
    ).toBe(false);
  });

  it("should detect reused process IDs", () => {
    expect(
      isSameProcess(original, {
        ...original,
        creationDate: "2026-12-02T10:05:00.000Z",
      }),
    ).toBe(false);
  });

  it("should not confirm identity without a creation date", () => {
    expect(
      isSameProcess(original, {
        ...original,
        creationDate: null,
      }),
    ).toBe(false);
  });

  it("should identify surviving processes", () => {
    expect(getSurvivingProcesses([original], [original])).toEqual([original]);
  });

  it("should exclude terminated processes", () => {
    expect(getSurvivingProcesses([original], [])).toEqual([]);
  });

  it("should exclude reused process IDs", () => {
    expect(
      getSurvivingProcesses(
        [original],
        [
          {
            ...original,
            creationDate: "2026-12-02T10:05:00.000Z",
          },
        ],
      ),
    ).toEqual([]);
  });

  it("should reject unverifiable process identities", () => {
    expect(() =>
      getSurvivingProcesses(
        [original],
        [
          {
            ...original,
            creationDate: null,
          },
        ],
      ),
    ).toThrow("Could not verify process identity");
  });
});

describe("Windows Process Snapshot Parsing", () => {
  const validProcess = {
    ProcessId: 1000,
    ParentProcessId: 500,
    CreationDate: "2026-12-02T10:00:00.0000000Z",
  };

  it("should parse a valid process snapshot", () => {
    expect(parseWindowsProcessSnapshot(JSON.stringify([validProcess]))).toEqual(
      [
        {
          processId: 1000,
          parentProcessId: 500,
          creationDate: validProcess.CreationDate,
        },
      ],
    );
  });

  it("should reject malformed JSON", () => {
    expect(() => parseWindowsProcessSnapshot("{ invalid json")).toThrow();
  });

  it("should reject non-array snapshots", () => {
    expect(() =>
      parseWindowsProcessSnapshot(JSON.stringify(validProcess)),
    ).toThrow("Invalid Windows process snapshot");
  });

  it("should reject invalid process IDs", () => {
    expect(() =>
      parseWindowsProcessSnapshot(
        JSON.stringify([{ ...validProcess, ProcessId: -1 }]),
      ),
    ).toThrow("Invalid Windows process entry");
  });

  it("should reject invalid creation dates", () => {
    expect(() =>
      parseWindowsProcessSnapshot(
        JSON.stringify([{ ...validProcess, CreationDate: "invalid" }]),
      ),
    ).toThrow("Invalid Windows process entry");
  });

  it("should accept missing creation timestamps", () => {
    const result = parseWindowsProcessSnapshot(
      JSON.stringify([{ ...validProcess, CreationDate: null }]),
    );

    expect(result[0]?.creationDate).toBeNull();
  });

  it("should reject duplicate process IDs", () => {
    expect(() =>
      parseWindowsProcessSnapshot(JSON.stringify([validProcess, validProcess])),
    ).toThrow("Duplicate process ID");
  });

  it("should reject non-canonical creation timestamps", () => {
    expect(() =>
      parseWindowsProcessSnapshot(
        JSON.stringify([
          {
            ...validProcess,
            CreationDate: "2026-12-02T10:00:00+01:00",
          },
        ]),
      ),
    ).toThrow("Invalid Windows process entry");
  });
});
