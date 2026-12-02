import * as ts from "typescript";
import path from "node:path";
import { isBuiltin } from "node:module";

import type {
  Dependency,
  DependencyAnalysisResult,
} from "../../types/dependency.types.js";

interface ModuleReference {
  specifier: string;
  resolutionMode: ts.ResolutionMode;
}

function extractModuleSpecifiers(
  sourceFile: ts.SourceFile,
  compilerOptions: ts.CompilerOptions,
): ModuleReference[] {
  const references = new Map<string, ModuleReference>();

  function addReference(
    specifier: string,
    resolutionMode: ts.ResolutionMode,
  ): void {
    const key = JSON.stringify([specifier, resolutionMode]);

    references.set(key, {
      specifier,
      resolutionMode,
    });
  }

  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      addReference(
        node.moduleSpecifier.text,
        ts.getModeForUsageLocation(
          sourceFile,
          node.moduleSpecifier,
          compilerOptions,
        ),
      );
    }

    if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const argument = node.arguments[0];

      if (argument && ts.isStringLiteral(argument)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          addReference(argument.text, ts.ModuleKind.ESNext);
        } else if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require"
        ) {
          addReference(argument.text, ts.ModuleKind.CommonJS);
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return [...references.values()];
}

function normalizePath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function isInsideRepository(repositoryRoot: string, filePath: string): boolean {
  const relativePath = path.relative(repositoryRoot, filePath);

  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}

function resolveDependency(
  sourceFile: ts.SourceFile,
  reference: ModuleReference,
  repositoryRoot: string,
  compilerOptions: ts.CompilerOptions,
  resolutionCache: ts.ModuleResolutionCache,
): Dependency {
  const { specifier: moduleSpecifier, resolutionMode } = reference;
  const sourceFilePath = normalizePath(
    path.relative(repositoryRoot, sourceFile.fileName),
  );

  const dependency: Dependency = {
    sourceFile: sourceFilePath,
    moduleSpecifier,
    targetFile: null,
    kind: "unresolved",
  };

  if (isBuiltin(moduleSpecifier)) {
    return {
      ...dependency,
      kind: "external",
    };
  }

  const { resolvedModule } = ts.resolveModuleName(
    moduleSpecifier,
    sourceFile.fileName,
    compilerOptions,
    ts.sys,
    resolutionCache,
    undefined,
    resolutionMode,
  );

  if (!resolvedModule) {
    return dependency;
  }

  const targetFile = resolvedModule.resolvedFileName;

  if (
    resolvedModule.isExternalLibraryImport ||
    !isInsideRepository(repositoryRoot, targetFile)
  ) {
    return {
      ...dependency,
      kind: "external",
    };
  }

  return {
    ...dependency,
    targetFile: normalizePath(path.relative(repositoryRoot, targetFile)),
    kind: "internal",
  };
}

export function analyzeDependencies(
  repositoryDirectory: string,
): DependencyAnalysisResult {
  const repositoryRoot = path.resolve(repositoryDirectory);

  const configPath = path.join(repositoryRoot, "tsconfig.json");

  if (!ts.sys.fileExists(configPath)) {
    throw new Error("Could not locate tsconfig.json");
  }

  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);

  if (configFile.error) {
    throw new Error(
      ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"),
    );
  }

  const parsedConfig = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(configPath).split(path.sep).join("/"),
  );

  if (parsedConfig.errors.length > 0) {
    throw new Error(
      parsedConfig.errors
        .map((error) =>
          ts.flattenDiagnosticMessageText(error.messageText, "\n"),
        )
        .join("\n"),
    );
  }

  const program = ts.createProgram(
    parsedConfig.fileNames,
    parsedConfig.options,
  );

  const sourceFiles = program
    .getSourceFiles()
    .filter(
      (sourceFile) =>
        !sourceFile.isDeclarationFile &&
        !program.isSourceFileFromExternalLibrary(sourceFile) &&
        isInsideRepository(repositoryRoot, sourceFile.fileName),
    );

  const files = sourceFiles.map((sourceFile) =>
    normalizePath(path.relative(repositoryRoot, sourceFile.fileName)),
  );

  const dependencies: Dependency[] = [];

  const resolutionCache = ts.createModuleResolutionCache(
    repositoryRoot,
    (fileName) =>
      ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase(),
    parsedConfig.options,
  );

  for (const sourceFile of sourceFiles) {
    const references = extractModuleSpecifiers(
      sourceFile,
      parsedConfig.options,
    );

    for (const reference of references) {
      const dependency = resolveDependency(
        sourceFile,
        reference,
        repositoryRoot,
        parsedConfig.options,
        resolutionCache,
      );

      dependencies.push(dependency);
    }
  }

  return {
    repositoryDirectory: repositoryRoot,
    files,
    dependencies,
  };
}
