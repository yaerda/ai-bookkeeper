import { AzureCliCredential, ManagedIdentityCredential } from "@azure/identity";
import type { AiConfig } from "./aiConfig.js";

const credentials = new Map<AiConfig["credentialMode"], ManagedIdentityCredential | AzureCliCredential>();

export function getAiCredential(mode: AiConfig["credentialMode"]) {
  let credential = credentials.get(mode);
  if (!credential) {
    credential = mode === "azure-cli" ? new AzureCliCredential() : new ManagedIdentityCredential();
    credentials.set(mode, credential);
  }
  return credential;
}
