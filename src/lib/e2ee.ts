// E2EE extension placeholder — Phase 5 only.
// Phase 1A implements TRANSPORT encryption only (HTTPS/WSS in deployment;
// local dev runs over HTTP on localhost). There is NO end-to-end encryption
// in this build, and the UI must say so: "传输加密，端到端加密建设中".
// DO NOT claim E2EE anywhere in UI, API responses or docs.
//
// Phase 5 design sketch (from Phase 0 SECURITY_AND_PRIVACY §3.5/§5):
//  - 1v1: Signal-protocol-style X3DH + Double Ratchet, OR unified MLS (RFC 9420)
//  - Group: MLS (RFC 9420) via a mature, audited WASM library (OpenMLS / ts-mls)
//    — to be re-evaluated at Phase 2 pre-research; libsignal-protocol-javascript
//    is archived (2021-08-05) and @signalapp/libsignal-client is Node-native
//    and cannot run in browsers, so neither may be used.
//  - NEVER invent a custom cryptographic protocol. Only vetted libraries.
//  - Key material lives on-device; the server must never hold private keys.
//
// These types are extension points only — no crypto is performed here.

export type E2eeStatus = 'not_implemented'; // Phase 1A: always this value.

export const E2EE_STATUS: E2eeStatus = 'not_implemented';

/** Future per-device key bundle (Phase 5). Kept as a type placeholder. */
export interface FutureDeviceKeyBundle {
  userId: string;
  deviceId: string;
  identityKeyPublic: string; // Ed25519 public key (base64)
  signedPreKeyPublic: string; // X25519 signed pre-key public
  oneTimePreKeysPublic: string[];
}

/** Future per-message envelope (Phase 5). `ciphertext` replaces plaintext `body`. */
export interface FutureEncryptedEnvelope {
  messageId: string;
  senderDeviceId: string;
  ciphertext: string; // base64 — server stores/forwards only, never decrypts
  ratchetEpoch: number;
}

/** UI copy contract: the only encryption claim Phase 1A may display. */
export const ENCRYPTION_DISCLAIMER = '传输加密，端到端加密建设中';
