import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { analyzeDependencies } from "../../../src/analysis/dependency/dependency.analyzer.js";

describe("Dependency Analyzer", () => {
  let repositoryDirectory: string;

  beforeEach(() => {
    repositoryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), "dependency-analyzer-test-"),
    );

    fs.writeFileSync(
      path.join(repositoryDirectory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
        },
        include: ["src/**/*.ts"],
      }),
    );

    fs.writeFileSync(
      path.join(repositoryDirectory, "package.json"),
      JSON.stringify({
        type: "module",
      }),
    );
  });

  afterEach(() => {
    fs.rmSync(repositoryDirectory, {
      recursive: true,
      force: true,
    });
  });

  function createSourceFile(filePath: string, content: string): void {
    const absolutePath = path.join(repositoryDirectory, filePath);

    fs.mkdirSync(path.dirname(absolutePath), {
      recursive: true,
    });

    fs.writeFileSync(absolutePath, content);
  }

  it("should detect type-only dependencies", () => {
    createSourceFile("src/types.ts", "export interface Player { id: string; }");

    createSourceFile(
      "src/index.ts",
      'import type { Player } from "./types.js";',
    );

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "./types.js",
      targetFile: "src/types.ts",
      kind: "internal",
    });
  });

  it("should detect relationships between circular dependencies", () => {
    createSourceFile("src/a.ts", 'import "./b.js"; export const a = 1;');

    createSourceFile("src/b.ts", 'import "./a.js"; export const b = 2;');

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toHaveLength(2);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/a.ts",
      moduleSpecifier: "./b.js",
      targetFile: "src/b.ts",
      kind: "internal",
    });

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/b.ts",
      moduleSpecifier: "./a.js",
      targetFile: "src/a.ts",
      kind: "internal",
    });
  });

  it("should resolve TypeScript path aliases", () => {
    fs.writeFileSync(
      path.join(repositoryDirectory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          paths: {
            "@services/*": ["./src/services/*"],
          },
        },
        include: ["src/**/*.ts"],
      }),
    );

    createSourceFile(
      "src/services/wallet.service.ts",
      "export const balance = 100;",
    );

    createSourceFile(
      "src/index.ts",
      'import { balance } from "@services/wallet.service.js";',
    );

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "@services/wallet.service.js",
      targetFile: "src/services/wallet.service.ts",
      kind: "internal",
    });
  });

  it("should classify installed npm packages as external", () => {
    createSourceFile(
      "node_modules/example-package/package.json",
      JSON.stringify({
        name: "example-package",
        version: "1.0.0",
        types: "index.d.ts",
      }),
    );

    createSourceFile(
      "node_modules/example-package/index.d.ts",
      "export declare const value: number;",
    );

    createSourceFile(
      "src/index.ts",
      'import { value } from "example-package";',
    );

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "example-package",
      targetFile: null,
      kind: "external",
    });

    expect(result.files).not.toContain(
      "node_modules/example-package/index.d.ts",
    );
  });

  it("should detect CommonJS require dependencies", () => {
    createSourceFile("src/service.ts", "export const value = 1;");

    createSourceFile(
      "src/index.ts",
      'const service = require("./service.js");',
    );

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "./service.js",
      targetFile: "src/service.ts",
      kind: "internal",
    });
  });

  it("should throw when tsconfig.json is missing", () => {
    fs.rmSync(path.join(repositoryDirectory, "tsconfig.json"));

    expect(() => analyzeDependencies(repositoryDirectory)).toThrow(
      "Could not locate tsconfig.json",
    );
  });

  it("should throw when tsconfig.json contains invalid JSON", () => {
    fs.writeFileSync(
      path.join(repositoryDirectory, "tsconfig.json"),
      "{ invalid json",
    );

    expect(() => analyzeDependencies(repositoryDirectory)).toThrow();
  });

  it("should throw when compiler options are invalid", () => {
    fs.writeFileSync(
      path.join(repositoryDirectory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "INVALID_TARGET",
        },
        include: ["src/**/*.ts"],
      }),
    );

    createSourceFile("src/index.ts", "export const value = 1;");

    expect(() => analyzeDependencies(repositoryDirectory)).toThrow(/target/i);
  });

  it("should throw when no source files are found", () => {
    expect(() => analyzeDependencies(repositoryDirectory)).toThrow(
      /No inputs were found/i,
    );
  });

  it("should discover source files without dependencies", () => {
    createSourceFile("src/index.ts", "export const value = 1;");

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.files).toEqual(["src/index.ts"]);
    expect(result.dependencies).toEqual([]);
  });

  it("should not classify files outside the repository as internal", () => {
    const externalDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), "external-dependency-"),
    );

    try {
      const externalFile = path.join(externalDirectory, "external.ts");

      fs.writeFileSync(externalFile, "export const value = 1;");

      const moduleSpecifier = path
        .relative(path.join(repositoryDirectory, "src"), externalFile)
        .split(path.sep)
        .join("/")
        .replace(/\.ts$/, ".js");

      createSourceFile(
        "src/index.ts",
        `import { value } from "${moduleSpecifier}";`,
      );

      const result = analyzeDependencies(repositoryDirectory);

      expect(result.files).toEqual(["src/index.ts"]);

      expect(result.dependencies).toContainEqual({
        sourceFile: "src/index.ts",
        moduleSpecifier,
        targetFile: null,
        kind: "external",
      });
    } finally {
      fs.rmSync(externalDirectory, {
        recursive: true,
        force: true,
      });
    }
  });

  it("should resolve the same specifier differently for ESM and CommonJS", () => {
    fs.writeFileSync(
      path.join(repositoryDirectory, "package.json"),
      JSON.stringify({
        type: "module",
        imports: {
          "#service": {
            import: "./src/esm-service.mts",
            require: "./src/cjs-service.cts",
          },
        },
      }),
    );

    createSourceFile("src/esm-service.mts", "export const value = 1;");

    createSourceFile("src/cjs-service.cts", "export const value = 2;");

    createSourceFile(
      "src/index.ts",
      `
      import { value } from "#service";
      const service = require("#service");
    `,
    );

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "#service",
      targetFile: "src/esm-service.mts",
      kind: "internal",
    });

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "#service",
      targetFile: "src/cjs-service.cts",
      kind: "internal",
    });

    expect(result.dependencies).toHaveLength(2);
  });

  it("should resolve internal dependencies", () => {
    createSourceFile("src/service.ts", "export const value = 1;");

    createSourceFile("src/index.ts", 'import { value } from "./service.js";');

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "./service.js",
      targetFile: "src/service.ts",
      kind: "internal",
    });
  });

  it("should classify Node.js built-in modules as external", () => {
    createSourceFile("src/index.ts", 'import path from "node:path";');

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "node:path",
      targetFile: null,
      kind: "external",
    });
  });

  it("should identify unresolved dependencies", () => {
    createSourceFile("src/index.ts", 'import { value } from "./missing.js";');

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "./missing.js",
      targetFile: null,
      kind: "unresolved",
    });
  });

  it("should not duplicate identical module specifiers", () => {
    createSourceFile(
      "src/service.ts",
      "export const a = 1; export const b = 2;",
    );

    createSourceFile(
      "src/index.ts",
      `
        import { a } from "./service.js";
        import { b } from "./service.js";
      `,
    );

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toHaveLength(1);
  });

  it("should detect re-export dependencies", () => {
    createSourceFile("src/service.ts", "export const value = 1;");

    createSourceFile("src/index.ts", 'export * from "./service.js";');

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "./service.js",
      targetFile: "src/service.ts",
      kind: "internal",
    });
  });

  it("should detect dynamic import dependencies", () => {
    createSourceFile("src/service.ts", "export const value = 1;");

    createSourceFile(
      "src/index.ts",
      'export const load = () => import("./service.js");',
    );

    const result = analyzeDependencies(repositoryDirectory);

    expect(result.dependencies).toContainEqual({
      sourceFile: "src/index.ts",
      moduleSpecifier: "./service.js",
      targetFile: "src/service.ts",
      kind: "internal",
    });
  });
});
