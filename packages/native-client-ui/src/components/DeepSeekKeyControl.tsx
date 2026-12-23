"use client";

import {
  CMP_METHODS,
  cliStoreSetDeepseekKeyParamsSchema,
  cliStoreSetDeepseekKeyResultSchema,
} from "@cloud-machine/client-contracts";
import { DeepSeekKeyButton } from "@cloud-machine/workspace-ui/deepseek-key-button";

import { useMachineRpc } from "../lib/use-machine-rpc";

export function DeepSeekKeyControl(props: { machineId: string; enabled: boolean }) {
  const { rpc, connState } = useMachineRpc(props.machineId, props.enabled);
  return (
    <DeepSeekKeyButton
      enabled={props.enabled && connState === "connected"}
      saveKey={async (apiKey) => {
        const params = cliStoreSetDeepseekKeyParamsSchema.parse({ apiKey });
        cliStoreSetDeepseekKeyResultSchema.parse(
          await rpc.call(CMP_METHODS.CLI_STORE_SET_DEEPSEEK_KEY, params),
        );
      }}
    />
  );
}
