import { defineConfig } from "vite-plus";
import { typedScopeJsNoImport } from "./vite.measure-variants.ts";

export default defineConfig({ lint: typedScopeJsNoImport });
