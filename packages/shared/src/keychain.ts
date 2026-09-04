/**
 * Back-compatible aliases for the pre-Windows Keychain API.
 *
 * The store is no longer necessarily a Keychain (see ./secrets.ts), but these names are
 * referenced across the workspace and read fine as "the OS credential store" — renaming
 * every call site bought nothing. New code should import from `./secrets.js` directly.
 */
export {
  ANTHROPIC_API_KEY_SECRET as ANTHROPIC_API_KEY_KEYCHAIN_SERVICE,
  readSecret as readKeychainSecret,
  readSecretSync as readKeychainSecretSync,
  writeSecret as writeKeychainSecret,
  deleteSecret as deleteKeychainSecret,
} from "./secrets.js";
