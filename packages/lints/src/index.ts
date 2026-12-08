import { apiJsdocLayout } from "./rules/api-jsdoc-layout.ts";
import { requireKindTag } from "./rules/require-kind-tag.ts";

export default {
  meta: { name: "alchemy" },
  rules: {
    "api-jsdoc-layout": apiJsdocLayout,
    "require-kind-tag": requireKindTag,
  },
};
