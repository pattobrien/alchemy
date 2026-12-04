import * as Limrun from "@alchemy.run/limrun";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as LimrunSdk from "@distilled.cloud/limrun";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as macos from "@distilled.cloud/limrun/macos";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { INSTANCES } from "./fixtures/limit.ts";
import AgentV2, { AgentNewGreeting } from "./fixtures/program-v2.ts";
import AgentV3 from "./fixtures/program-v3.ts";
import Agent from "./fixtures/program.ts";

const { test } = Test.make({ providers: Limrun.providers(), limit: INSTANCES });

const tags = ["provider:limrun", "provider:limrun:sandbox", "live"];

const instanceState = (sandboxId: string) =>
  limrun.getMacosInstance({ id: sandboxId }).pipe(
    Effect.map((instance): string => instance.status.state),
    Effect.catchTag("InstanceNotFound", () => Effect.succeed("terminated")),
  );

const runInGuest = (sandboxId: string, commandLine: string) =>
  Effect.gen(function* () {
    const instance = yield* limrun.getMacosInstance({ id: sandboxId });
    return yield* Effect.gen(function* () {
      const { execId } = yield* macos.createExec({
        command: "run",
        commandLine,
        timeoutSeconds: 10,
      });
      const events = yield* Stream.runCollect(macos.streamExecEvents({ execId }));
      const stdout = Array.from(events).flatMap((event) =>
        event._tag === "Stdout" ? [event.line] : [],
      );
      return stdout.join("\n");
    }).pipe(Effect.provide(LimrunSdk.instanceConnectionFor(instance)));
  });

const curlInGuest = (sandboxId: string, port: number) =>
  runInGuest(sandboxId, `curl -s --max-time 5 http://127.0.0.1:${port}/`).pipe(
    Effect.map((stdout): unknown => JSON.parse(stdout)),
  );

test.provider(
  "a sandbox that runs an Effect program: deploy, change the code, change only env, plan no change, heal a stopped program, replace, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Agent;
        }),
      );
      const id = first.sandboxId;
      expect(first.program?.port).toEqual(3000);
      const envMode = yield* runInGuest(id, `stat -f %Lp "$HOME"/.alchemy/program/*/.env`);
      expect(envMode).toEqual("600");
      const served = yield* curlInGuest(id, 3000);
      expect(served).toMatchObject({
        version: 1,
        greeting: "hello-from-limrun",
        node: expect.stringMatching(/^v\d+/),
      });

      const v2 = Effect.gen(function* () {
        return yield* AgentV2;
      });
      const changed = yield* stack.deploy(v2);
      expect(changed.sandboxId).toEqual(id);
      expect(changed.program?.codeHash).not.toEqual(first.program?.codeHash);
      const servedChanged = yield* curlInGuest(id, 3000);
      expect(servedChanged).toMatchObject({ version: 2 });

      const greeting = Effect.gen(function* () {
        return yield* AgentNewGreeting;
      });
      const regreeted = yield* stack.deploy(greeting);
      expect(regreeted.sandboxId).toEqual(id);
      expect(regreeted.program?.codeHash).toEqual(changed.program?.codeHash);
      expect(regreeted.program?.envHash).not.toEqual(changed.program?.envHash);
      const servedRegreeted = yield* curlInGuest(id, 3000);
      expect(servedRegreeted).toMatchObject({
        version: 2,
        greeting: "hola-from-limrun",
      });

      const plan = yield* stack.plan(greeting);
      expect(plan.resources.Agent.action).toBe("noop");

      yield* runInGuest(
        id,
        `pid=$(cat "$HOME/.alchemy/program/pid"); kill $pid; while kill -0 $pid 2>/dev/null; do sleep 0.2; done`,
      );
      const stopped = yield* stack.plan(greeting);
      expect(stopped.resources.Agent.action).toBe("update");
      const healed = yield* stack.deploy(greeting);
      expect(healed.sandboxId).toEqual(id);
      const servedHealed = yield* curlInGuest(id, 3000);
      expect(servedHealed).toMatchObject({ version: 2 });

      const replaced = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* AgentV3;
        }),
      );
      expect(replaced.sandboxId).not.toEqual(id);
      expect(replaced.inactivityTimeout).toBe("4m0s");
      const replacedState = yield* instanceState(id);
      expect(["terminating", "terminated"]).toContain(replacedState);
      const servedReplaced = yield* curlInGuest(replaced.sandboxId, 3000);
      expect(servedReplaced).toMatchObject({ version: 2 });

      yield* stack.destroy();
      const destroyedState = yield* instanceState(replaced.sandboxId);
      expect(["terminating", "terminated"]).toContain(destroyedState);
    }),
  { tags, timeout: 120_000 },
);
