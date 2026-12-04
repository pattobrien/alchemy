import * as Cloudflare from "@alchemy.run/cloudflare";
import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { runCommandSync } from "@distilled.cloud/namespacelabs/unstable/compute_command";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import AISandboxesMacWorker from "./fixtures/ai-sandboxes-mac.ts";
import { Exec, makeSuite, Ok, outOfBand } from "./fixtures/ai-sandboxes-oob.ts";

const providers = Layer.mergeAll(NamespaceLabs.providers(), Cloudflare.providers());
const { test, afterAll, deploy, destroy } = Test.make({ providers });

const STACK_NAME = "NamespaceLabsAISandboxesMacStack";

const Stack = Alchemy.Stack(
  STACK_NAME,
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* AISandboxesMacWorker;
    return { url: worker.url.as<string>(), stage: yield* Stage };
  }),
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const KEY = "ai-sbx-mac";
const SHOT = "/Volumes/devbox/workspace/ai-sandbox-shot.png";

test(
  "a tool call in a macOS sandbox takes a screenshot of the GUI session",
  Effect.gen(function* () {
    const deployed = yield* deploy(Stack);
    const { call, devboxesOf, onlyDevboxOf, expectGone, withinBudget, instanceOf } = makeSuite(
      STACK_NAME,
      Effect.succeed(deployed),
    );
    yield* withinBudget(KEY);
    const shot = yield* call(`/exec/${KEY}`, Exec, {
      cmd: `id -un && rm -f ${SHOT} && screencapture -x ${SHOT}`,
    });
    expect(shot).toMatchObject({ exitCode: 0, stdout: "runner\n" });

    const devbox = yield* onlyDevboxOf(KEY);
    expect(devbox.instanceShape?.os).toBe("macos");
    const size = yield* runCommandSync({
      instanceId: yield* instanceOf(devbox.name),
      command: { command: ["/usr/bin/stat", "-f", "%z", SHOT] },
    });
    expect(size.exitCode).toBe(0);
    expect(Number(new TextDecoder().decode(size.stdout).trim())).toBeGreaterThan(0);

    yield* call(`/remove/${KEY}`, Ok);
    expect(yield* devboxesOf(KEY)).toEqual([]);
    yield* expectGone(devbox.name);
  }).pipe(outOfBand),
  {
    tags: ["live", "provider:namespacelabs", "provider:cloudflare", "provider:ai"],
    exclusive: "namespacelabs:devboxes",
    timeout: 70_000,
  },
);
