import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ClaudeSignIn from "./ClaudeSignIn.ts";
import { hasClaudeAuthenticationOverride } from "./ClaudeSkills.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "Claude subscription recovery",
  (it) => {
    it.effect("remembers a rejected login across driver creation and clears it after sign-in", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped();
        const marker = path.join(directory, "claude-auth", "profile");
        const first = yield* ClaudeSignIn.makeRejection(marker);
        assert.isFalse(first.rejection.value);
        yield* first.setRejected(true);

        const reopened = yield* ClaudeSignIn.makeRejection(marker);
        assert.isTrue(reopened.rejection.value);
        yield* reopened.setRejected(false);

        const recovered = yield* ClaudeSignIn.makeRejection(marker);
        assert.isFalse(recovered.rejection.value);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps a project API key rejection separate from the saved subscription", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped();
        const config = { homePath: path.join(cwd, "account") };
        const projectSettings = path.join(cwd, ".claude");
        yield* fs.makeDirectory(projectSettings);
        yield* fs.writeFileString(
          path.join(projectSettings, "settings.json"),
          '{"env":{"ANTHROPIC_API_KEY":"fixture"}}',
        );

        assert.isFalse(yield* hasClaudeAuthenticationOverride(config, undefined, {}));
        assert.isTrue(yield* hasClaudeAuthenticationOverride(config, cwd, {}));
      }).pipe(Effect.scoped),
    );

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "runs the CLI with the selected config and accepts only the owning client's code",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* fs.makeTempDirectoryScoped();
          const cwd = yield* fs.realPath(directory);
          const executable = path.join(cwd, "claude");
          const configDir = path.join(cwd, "account config");
          const url = "https://claude.ai/oauth/authorize?state=fixture";
          yield* fs.writeFileString(
            executable,
            [
              "#!/bin/sh",
              '[ "$*" = "auth login --claudeai" ] || exit 1',
              '[ "$CLAUDE_CONFIG_DIR" = "$PWD/account config" ] || exit 2',
              'printf "%s\\n" "https://example.com/oauth/authorize?state=fixture"',
              `printf "%s\\n" "${url}"`,
              "IFS= read -r code",
              '[ "$code" = "fixture-code" ] || exit 3',
            ].join("\n"),
          );
          yield* fs.chmod(executable, 0o700);
          const marker = yield* ClaudeSignIn.makeRejection(path.join(cwd, "rejected"));
          yield* marker.setRejected(true);
          const instanceId = ProviderInstanceId.make("claude-recovery");
          const auth = yield* ClaudeSignIn.make({
            instanceId,
            binaryPath: executable,
            cwd,
            environment: { CLAUDE_CONFIG_DIR: configDir },
            credentialKey: configDir,
            available: Effect.succeed(true),
            onSignedIn: marker.setRejected(false),
          });
          const phase = (owner: string, phase: ProviderAuthState["phase"]) =>
            auth.subscribe(owner).pipe(
              Stream.filter((state) => state.phase === phase),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
          yield* auth.start("client");
          const active = yield* phase("client", "waiting");
          assert.equal(active.authorizationUrl, url);
          assert.equal((yield* phase("other-client", "waiting")).authorizationUrl, null);
          const input = {
            instanceId,
            flowId: active.flowId!,
            interactionId: active.interaction!.id,
            response: { type: "credentials", values: { code: "fixture-code" } },
          } as const;
          assert.isTrue(yield* auth.respond!("other-client", input).pipe(Effect.isFailure));
          yield* auth.respond!("client", input);
          yield* phase("client", "succeeded");
          assert.isFalse(marker.rejection.value);
        }).pipe(Effect.scoped),
    );
  },
);
