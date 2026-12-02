import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "executor",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.ExecutorAuth,
  ),
});
