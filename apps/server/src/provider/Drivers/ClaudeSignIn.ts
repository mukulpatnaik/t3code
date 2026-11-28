// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export function rejectionCacheKey(
  instanceId: ProviderInstanceId,
  configDir: string,
  binaryPath: string,
): string {
  return NodeCrypto.createHash("sha256")
    .update(instanceId)
    .update("\0")
    .update(configDir)
    .update("\0")
    .update(binaryPath)
    .digest("hex");
}

export const makeRejection = Effect.fn("ClaudeSignIn.makeRejection")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stored = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  const rejection = yield* SubscriptionRef.make(stored === "rejected");
  const lock = yield* Semaphore.make(1);
  const setRejected = Effect.fn("ClaudeSignIn.setRejected")(function* (rejected: boolean) {
    yield* lock.withPermit(
      Effect.gen(function* () {
        if (rejection.value === rejected) return;
        yield* writeFileStringAtomically({
          filePath,
          contents: rejected ? "rejected" : "verified",
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.ignore({ log: true }),
        );
        yield* SubscriptionRef.set(rejection, rejected);
      }),
    );
  }, Effect.uninterruptible);
  return { rejection, setRejected };
});

const authMethod = {
  id: "claude-subscription",
  name: "Claude subscription",
  description: null,
  type: "agent",
} as const;

export const make = Effect.fn("ClaudeSignIn.make")(function* (options: {
  instanceId: ProviderInstanceId;
  binaryPath: string;
  cwd: string;
  environment: NodeJS.ProcessEnv;
  credentialKey: string;
  available: Effect.Effect<boolean>;
  onSignedIn: Effect.Effect<void>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fail = (operation: string, detail: string) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation, detail });

  const authenticate = Effect.fn("ClaudeSignIn.authenticate")(function* (
    _method: string,
    flow: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    const code = yield* Deferred.make<string>();
    const child = yield* spawner
      .spawn(
        ChildProcess.make(options.binaryPath, ["auth", "login", "--claudeai"], {
          cwd: options.cwd,
          // The client opens the CLI's manual OAuth URL, including for remote hosts.
          env: { ...options.environment, BROWSER: "false" },
          extendEnv: false,
          shell: false,
        }),
      )
      .pipe(Effect.mapError(() => fail("start", "Could not launch Claude Code sign-in.")));

    yield* Stream.fromEffect(Deferred.await(code)).pipe(
      Stream.map((value) => `${value}\n`),
      Stream.encodeText,
      Stream.run(child.stdin),
      Effect.ignore,
      Effect.forkScoped,
    );
    yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);
    let published = false;
    const output = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        const url = URL.parse(line.trim());
        if (
          published ||
          url?.origin !== "https://claude.ai" ||
          url.pathname !== "/oauth/authorize" ||
          url.username ||
          url.password
        )
          return Effect.void;
        published = true;
        return flow.setInteraction(
          {
            type: "credentials",
            id: "claude-authorization-code",
            url: url.href,
            fields: [{ name: "code", label: "Authorization code", secret: true }],
          },
          (response) => {
            const value =
              response.type === "credentials" ? response.values.code?.trim() : undefined;
            if (!value || /\s/.test(value))
              return Effect.fail(fail("respond", "Enter the authorization code from Claude."));
            return Deferred.succeed(code, value).pipe(Effect.andThen(flow.verifying));
          },
        );
      }),
      Effect.forkScoped,
    );
    yield* Fiber.join(output).pipe(
      Effect.mapError(() => fail("start", "Claude Code closed its sign-in output unexpectedly.")),
    );
    const exit = yield* child.exitCode.pipe(
      Effect.mapError(() => fail("start", "Claude Code sign-in stopped unexpectedly.")),
    );
    if (Number(exit) !== 0)
      return yield* fail("start", "Claude Code could not finish sign-in. Start again.");
    yield* options.onSignedIn;
  });

  const logout = Effect.fail(fail("logout", "Sign out using Claude Code on this environment."));
  const controller = yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: options.credentialKey },
    methods: options.available.pipe(Effect.map((available) => (available ? [authMethod] : []))),
    authenticate,
    logout,
  });
  return { ...controller, logout: () => logout };
});
