import { Inject, Injectable } from '@nestjs/common';
import {
  derivePublicKey,
  signPayload,
  type ReleasePayload,
  type SessionPolicy,
  type SignatureEnvelope,
  type SigningKey,
  type VerificationKeyring,
} from '@focusguard/policy-schema';
import { CONFIG, type AppConfig } from '../../config/env';

/**
 * Holds the Ed25519 signing key. The private key only ever exists in backend
 * configuration; the extension receives public keys at build time.
 *
 * Startup verifies that the configured private key derives the configured
 * public key, so a mismatched keypair fails loudly instead of shipping
 * policies that no client can verify.
 */
@Injectable()
export class PolicySignerService {
  private readonly key: SigningKey;
  readonly keyring: VerificationKeyring;

  constructor(@Inject(CONFIG) config: AppConfig) {
    const derived = derivePublicKey(config.signingPrivateKey);
    if (derived !== config.signingPublicKey.toLowerCase()) {
      throw new Error(
        'POLICY_SIGNING_PUBLIC_KEY does not match POLICY_SIGNING_PRIVATE_KEY. Refusing to start.',
      );
    }
    this.key = {
      keyId: config.signingKeyId,
      privateKeyHex: config.signingPrivateKey,
      publicKeyHex: config.signingPublicKey,
    };
    this.keyring = { [this.key.keyId]: this.key.publicKeyHex };
    if (config.previousKeyId && config.previousPublicKey) {
      // The previous key stays in the ring during a rotation window so that
      // policies signed before the rotation still verify.
      this.keyring[config.previousKeyId] = config.previousPublicKey;
    }
  }

  get currentKeyId(): string {
    return this.key.keyId;
  }

  signPolicy(policy: SessionPolicy): SignatureEnvelope {
    return signPayload(policy, this.key);
  }

  signRelease(payload: ReleasePayload): SignatureEnvelope {
    return signPayload(payload, this.key);
  }
}
