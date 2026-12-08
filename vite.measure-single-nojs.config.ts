import { defineConfig } from "vite-plus";
import { singleNoJs } from "./vite.measure-variants.ts";

export default defineConfig({ lint: singleNoJs });
