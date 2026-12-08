#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import { API, formatDiagnosticsWithColorAndContext } from "tsrs/sync";

const { values } = parseArgs({
  options: {
    outDir: { type: "string", default: "lib" },
  },
});

const root = process.cwd();
const sourceDir = path.join(root, "src");
const api = new API({ cwd: root });
const config = api.parseConfigFile(path.join(root, "tsconfig.json"));
const rootFiles = config.fileNames.filter(
  (file) => file.startsWith(`${sourceDir}${path.sep}`) && /\.tsx?$/.test(file),
);
const snapshot = api.createSnapshot({
  createPrograms: [
    {
      rootFiles,
      compilerOptions: {
        ...config.options,
        noEmit: false,
        noCheck: true,
        declaration: true,
        declarationMap: true,
        emitDeclarationOnly: true,
        rootDir: sourceDir,
        outDir: path.join(root, values.outDir),
      },
    },
  ],
});
const result = snapshot.operation.createdPrograms[0].emit();
const diagnostics = [...config.errors, ...result.diagnostics];
if (diagnostics.length > 0) {
  process.stderr.write(formatDiagnosticsWithColorAndContext(diagnostics, api));
}
snapshot.dispose();
api.close();
if (diagnostics.length > 0 || result.emitSkipped) process.exitCode = 1;
