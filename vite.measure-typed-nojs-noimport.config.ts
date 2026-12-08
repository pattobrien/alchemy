import { defineConfig } from "vite-plus";
import { typedScopeNoJsNoImport } from "./vite.measure-variants.ts";

export default defineConfig({ lint: typedScopeNoJsNoImport });
