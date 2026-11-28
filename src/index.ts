export { DISCOVERY_PATH } from './consts.ts';
export { PAIRING_DEFAULTS, type PairingSettings } from './defaults.ts';
export { PairingError, PairingFailure } from './errors.ts';
export {
  ClientAuthMethod,
  type ClientRegistration,
  type ClientRequest,
  DeleteOutcome,
  deleteClient,
  discover,
  type ProviderMetadata,
  type RegisteredClient,
  registerClient,
} from './registration.ts';
export { parseSetupUrl, type SetupUrl } from './setup-url.ts';
