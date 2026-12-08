import { defineConfig } from "vite-plus";
import { singleNoImport } from "./vite.measure-variants.ts";

export default defineConfig({ lint: singleNoImport });
