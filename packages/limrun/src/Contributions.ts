import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "limrun",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.LimrunAuth,
  ),
});
