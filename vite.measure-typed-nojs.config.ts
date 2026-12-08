import { defineConfig } from "vite-plus";
import { typedScopeNoJs } from "./vite.measure-variants.ts";

export default defineConfig({ lint: typedScopeNoJs });
