import { defineConfig } from "vite-plus";
import { typedScopeJsLoadedNoRules } from "./vite.measure-variants.ts";

export default defineConfig({ lint: typedScopeJsLoadedNoRules });
