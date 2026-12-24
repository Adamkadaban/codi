import { X509Certificate, constants, createHash, verify } from "node:crypto";

import { decodeCbor, encodeCborArray, encodeCborBytes, encodeCborText } from "./cbor.ts";
import { AttestationError } from "./snp.ts";

/** Root CA fingerprint and EKU from the did:x509 issuer that Azure pins for confidential ACI utility VMs. */
const MICROSOFT_UVM_ROOT_SHA256 = "I__iuL25oXEVFdTP_aBLx_eT1RPHbCQ_ECBQfYZpt9s";
const MICROSOFT_UVM_EKU = "1.3.6.1.4.1.311.76.59.1.2";
const UVM_FEED = "ContainerPlat-AMD-UVM";

const COSE_ALG = 1;
const COSE_X5CHAIN = 33;

const RSA_PSS_HASHES: Record<number, string> = {
  [-37]: "sha256",
  [-38]: "sha384",
  [-39]: "sha512",
};

export interface UvmEndorsement {
  launchMeasurement: string;
  guestSvn: number;
}

/** Verifies Microsoft's signature over the utility VM measurement, so the guest OS itself is known-good. */
export function verifyUvmEndorsement(cose: Buffer): UvmEndorsement {
  const envelope = decodeCbor(cose);
  if (!Array.isArray(envelope) || envelope.length !== 4) {
    throw new AttestationError("UVM endorsement is not a COSE_Sign1 message");
  }
  const [protectedBytes, , payload, signature] = envelope;
  if (
    !Buffer.isBuffer(protectedBytes) ||
    !Buffer.isBuffer(payload) ||
    !Buffer.isBuffer(signature)
  ) {
    throw new AttestationError("UVM endorsement is malformed");
  }
  const header = decodeCbor(protectedBytes);
  if (!(header instanceof Map)) throw new AttestationError("UVM endorsement header is malformed");

  const leaf = verifyMicrosoftChain(header.get(COSE_X5CHAIN));

  const hash = RSA_PSS_HASHES[Number(header.get(COSE_ALG))];
  if (!hash) throw new AttestationError("Unsupported UVM endorsement signature algorithm");
  const signedBytes = encodeCborArray([
    encodeCborText("Signature1"),
    encodeCborBytes(protectedBytes),
    encodeCborBytes(Buffer.alloc(0)),
    encodeCborBytes(payload),
  ]);
  const key = {
    key: leaf.publicKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
  };
  if (!verify(hash, signedBytes, key, signature)) {
    throw new AttestationError("UVM endorsement signature is invalid");
  }
  if (header.get("feed") !== UVM_FEED) {
    throw new AttestationError("UVM endorsement is for a different product");
  }

  const claims = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
  const launchMeasurement = claims["x-ms-sevsnpvm-launchmeasurement"];
  if (typeof launchMeasurement !== "string") {
    throw new AttestationError("UVM endorsement has no launch measurement");
  }
  return {
    launchMeasurement: launchMeasurement.toLowerCase(),
    guestSvn: Number(claims["x-ms-sevsnpvm-guestsvn"]),
  };
}

function verifyMicrosoftChain(chain: unknown): X509Certificate {
  if (!Array.isArray(chain) || chain.length < 2 || !chain.every((c) => Buffer.isBuffer(c))) {
    throw new AttestationError("UVM endorsement has no certificate chain");
  }
  const certs = chain.map((der) => new X509Certificate(der as Buffer));
  certs.slice(0, -1).forEach((cert, index) => {
    const issuer = certs[index + 1];
    if (!cert.checkIssued(issuer) || !cert.verify(issuer.publicKey)) {
      throw new AttestationError("UVM endorsement certificate chain is broken");
    }
  });
  const root = createHash("sha256")
    .update(certs[certs.length - 1].raw)
    .digest("base64url");
  if (root !== MICROSOFT_UVM_ROOT_SHA256) {
    throw new AttestationError("UVM endorsement was not issued by Microsoft");
  }
  if (!certs[0].keyUsage?.includes(MICROSOFT_UVM_EKU)) {
    throw new AttestationError("UVM endorsement certificate has the wrong purpose");
  }
  return certs[0];
}
