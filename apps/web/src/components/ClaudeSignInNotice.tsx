import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { useEnvironmentProviders } from "../state/environments";
import { toastManager } from "./ui/toast";

export function ClaudeSignInNotice() {
  const providersByEnvironment = useEnvironmentProviders();
  const navigate = useNavigate();
  const gt = useGT();
  const shown = useRef(new Map<string, ReturnType<typeof toastManager.add>>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps notifications in sync with provider status
  useEffect(() => {
    const rejected = new Set<string>();
    for (const [environmentId, providers] of providersByEnvironment) {
      for (const provider of providers) {
        if (provider.auth.loginRejected !== true || !provider.setup?.canAuthenticate) continue;
        const key = JSON.stringify([environmentId, provider.instanceId]);
        rejected.add(key);
        if (shown.current.has(key)) continue;

        const toastId = toastManager.add({
          type: "warning",
          timeout: 0,
          title: gt("{provider} needs you to sign in again", {
            provider: provider.displayName ?? "Claude",
          }),
          actionProps: {
            children: gt("Open provider setup"),
            onClick: () => {
              toastManager.close(toastId);
              void navigate({
                to: "/settings/providers",
                search: { environmentId, instanceId: provider.instanceId },
              });
            },
          },
        });
        shown.current.set(key, toastId);
      }
    }
    for (const [key, toastId] of shown.current) {
      if (rejected.has(key)) continue;
      toastManager.close(toastId);
      shown.current.delete(key);
    }
  }, [gt, navigate, providersByEnvironment]);

  return null;
}
