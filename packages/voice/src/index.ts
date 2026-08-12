import type { Logger } from "@jarvis/shared";
import { readKeychainSecret } from "./keychain.js";
import { AzureSTTProvider } from "./azure-stt.js";
import { AzureTTSProvider } from "./azure-tts.js";

export * from "./types.js";
export { AzureSTTProvider } from "./azure-stt.js";
export { AzureTTSProvider } from "./azure-tts.js";
export { readKeychainSecret } from "./keychain.js";

export const AZURE_SPEECH_KEYCHAIN_SERVICE = "jarvis-azure-speech-key";

export interface VoiceProviders {
  stt: AzureSTTProvider;
  tts: AzureTTSProvider;
}

/** Loads the Azure Speech key from Keychain and constructs both providers (PLAN.md §16, §38). */
export async function createAzureVoiceProviders(region: string, logger: Logger): Promise<VoiceProviders> {
  const key = await readKeychainSecret(AZURE_SPEECH_KEYCHAIN_SERVICE);
  return {
    stt: new AzureSTTProvider(key, region, logger),
    tts: new AzureTTSProvider(key, region),
  };
}
