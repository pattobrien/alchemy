import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import type { State } from "alchemy/State/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

type Result = { readonly tool: string; readonly isError: boolean; readonly text: string };

class NotPropagated extends Data.TaggedError("NotPropagated")<{ readonly status: number }> {}

/** A directory that outlives a stopped sandbox on the platforms that keep a whole disk. */
const DEFAULT_DIR = "/var/tmp/pi-workspace";

/**
 * The same conversation on one sandbox platform: Pi's own tools and its
 * `grep` and `glob` work on the sandbox's files, the files outlive a
 * suspend, and a removed sandbox is replaced by an empty one. The model
 * runs on the Worker's AI binding, with no gateway.
 */
export const workspaceSuite = (options: {
  readonly platform: string;
  readonly providers: Layer.Layer<any, never, Alchemy.StackServices>;
  readonly api: Effect.Effect<{ readonly url: Alchemy.Output<string | undefined> }, any, any>;
  readonly state?: Layer.Layer<State, never, Alchemy.StackServices>;
  /** Checks out of band that nothing of the removed sandbox is left, given its key. */
  readonly removed?: (key: string) => Effect.Effect<void, any, any>;
  /**
   * The directory the conversation works in, for a platform that keeps only part of the disk.
   * @default "/var/tmp/pi-workspace"
   */
  readonly dir?: string;
}) => {
  const { platform, providers } = options;
  const dir = options.dir ?? DEFAULT_DIR;
  const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

  const Stack = Alchemy.Stack(
    `Pi${platform}WorkspaceStack`,
    { providers, state: options.state ?? Cloudflare.state() },
    Effect.gen(function* () {
      const api = yield* options.api;
      return { url: api.url.as<string>() };
    }),
  );

  // The first deploy builds the platform's base image.
  const stack = beforeAll(deploy(Stack), { timeout: 900_000 });
  afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

  /** Call the fixture's API; retries ride through a fresh workers.dev URL's first seconds only. */
  const call = (path: string, body?: unknown) =>
    Effect.gen(function* () {
      const { url } = yield* stack;
      const client = yield* HttpClient.HttpClient;
      const request =
        body === undefined
          ? HttpClientRequest.get(`${url}${path}`)
          : HttpClientRequest.post(`${url}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body));
      const response = yield* client.execute(request).pipe(
        Effect.flatMap((res) =>
          res.status === 404 || res.status === 503 || res.status === 522
            ? Effect.fail(new NotPropagated({ status: res.status }))
            : Effect.succeed(res),
        ),
        Effect.retry({
          while: (error) => error._tag === "NotPropagated",
          schedule: Schedule.exponential("500 millis"),
          times: 8,
        }),
      );
      if (response.status !== 200) {
        const text = yield* response.text;
        return yield* Effect.die(
          new Error(`${path} returned ${response.status}: ${text.slice(0, 2000)}`),
        );
      }
      return (yield* response.json) as any;
    });

  test(
    `Pi's coding tools run in a ${platform} sandbox that suspends, resumes and is removed`,
    Effect.gen(function* () {
      const name = `ws-${platform}`;
      const route = (action: string) => `/${name}/${action}`;
      let requests = 0;
      /** Send an input and return the results of the tool calls it made. */
      const prompt = Effect.fn(function* (text: string) {
        const before = ((yield* call(route("results"))) as ReadonlyArray<Result>).length;
        const { status } = yield* call(route("prompt"), { text, requestId: `ws-${++requests}` });
        expect(status).toBe("done");
        return ((yield* call(route("results"))) as ReadonlyArray<Result>).slice(before);
      });
      /** What the tool printed when it worked. A failure shows every result of the input. */
      const succeeded = (results: ReadonlyArray<Result>, tool: string) => {
        const worked = results.filter((result) => result.tool === tool && !result.isError);
        // Comparing prints every result of the input, which says why the tool failed.
        if (worked.length === 0) expect(results).toEqual(`a successful ${tool} result`);
        return worked.map((result) => result.text).join("\n");
      };

      yield* call(route("delete"), {});
      yield* call(route("create"), {});
      yield* Effect.gen(function* () {
        const wrote = yield* prompt(
          `Use the write tool to create ${dir}/alpha.txt containing exactly the text "needle-7391".`,
        );
        succeeded(wrote, "write");

        // Pi has no search tools of its own: these are `Pi.Grep` and `Pi.Glob`.
        const searched = yield* prompt(
          `Use the grep tool once, with pattern "needle-7391" and path "${dir}".`,
        );
        expect(succeeded(searched, "grep")).toContain("alpha.txt");
        const globbed = yield* prompt(
          `Use the glob tool once, with pattern "**/*.txt" and path "${dir}".`,
        );
        expect(succeeded(globbed, "glob")).toContain("alpha.txt");

        // Suspending twice is the same as once, and the next tool call finds the file.
        yield* call(route("suspend"), {});
        yield* call(route("suspend"), {});
        const resumed = yield* prompt(`Use bash to run: cat ${dir}/alpha.txt`);
        expect(succeeded(resumed, "bash")).toContain("needle-7391");

        // Removing twice is the same as once, and the next tool call gets an empty sandbox.
        const { key } = yield* call(route("key"));
        yield* call(route("remove"), {});
        yield* call(route("remove"), {});
        if (options.removed) yield* options.removed(key);
        const fresh = yield* prompt(`Use bash to run: ls ${dir}; echo listed`);
        expect(succeeded(fresh, "bash")).toContain("listed");
        expect(succeeded(fresh, "bash")).not.toContain("alpha.txt");
        // A failed assertion must not leave a sandbox running.
        yield* call(route("remove"), {});
        if (options.removed) yield* options.removed(key);
      }).pipe(Effect.ensuring(Effect.ignore(call(route("remove"), {}))));
    }),
    {
      tags: ["provider:cloudflare", "provider:pi", `provider:${platform}`, "live"],
      timeout: 420_000,
    },
  );
};
