import * as Limrun from "@alchemy.run/limrun";

export const BindingBox = Limrun.Sandbox("BindingBox", {
  inactivityTimeout: "3 minutes",
  hardTimeout: "15 minutes",
});
