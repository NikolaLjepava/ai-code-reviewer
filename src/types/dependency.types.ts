export type DependencyKind = "internal" | "external" | "unresolved";

export interface Dependency {
  sourceFile: string;
  moduleSpecifier: string;
  targetFile: string | null;
  kind: DependencyKind;
}

export interface DependencyAnalysisResult {
  repositoryDirectory: string;
  files: string[];
  dependencies: Dependency[];
}
