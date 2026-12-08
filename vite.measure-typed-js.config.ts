import { defineConfig } from "vite-plus";
import { typedScopeJs } from "./vite.measure-variants.ts";

export default defineConfig({ lint: typedScopeJs });
