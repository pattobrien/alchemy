import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "agent37",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.Agent37Auth,
  ),
});
