import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { ClaudeSignInNotice } from "./ClaudeSignInNotice";

const state = vi.hoisted(() => ({
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  add: vi.fn((_toast: { title: string; actionProps: { onClick: () => void } }) => "claude-sign-in"),
  close: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: () => state.providers,
}));
vi.mock(import("./ui/toast"), async (original) => ({
  ...(await original()),
  toastManager: { add: state.add, close: state.close } as never,
}));

it("offers recovery on launch for a previously rejected Claude sign-in", async () => {
  const environmentId = EnvironmentId.make("local");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    status: "error",
    auth: { status: "unauthenticated", loginRejected: true },
    setup: { canAuthenticate: true, canInstall: false },
    enabled: true,
    installed: true,
    version: "2.1.332",
    checkedAt: "2026-11-28T03:52:00Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
  state.providers = new Map([[environmentId, [provider]]]);
  await using screen = await render(<ClaudeSignInNotice />);
  const toast = state.add.mock.calls[0]?.[0];
  expect(toast?.title).toBe("Claude needs you to sign in again");
  toast?.actionProps.onClick();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/settings/providers",
    search: { environmentId, instanceId },
  });

  await screen.rerender(<ClaudeSignInNotice />);
  expect(state.add).toHaveBeenCalledTimes(1);

  state.providers = new Map([
    [environmentId, [{ ...provider, status: "ready", auth: { status: "authenticated" } }]],
  ]);
  await screen.rerender(<ClaudeSignInNotice />);
  expect(state.close).toHaveBeenCalledTimes(2);
  expect(state.close).toHaveBeenLastCalledWith("claude-sign-in");
});
