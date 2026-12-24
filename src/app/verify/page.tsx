import type { Metadata } from "next";
import { headers } from "next/headers";

import { REPOSITORY } from "@/lib/site";

export const metadata: Metadata = { title: "Verify" };

export default async function VerifyPage() {
  const requestHeaders = await headers();
  const host =
    process.env.CD_PUBLIC_HOST ??
    requestHeaders.get("x-forwarded-host") ??
    requestHeaders.get("host") ??
    "this-server";

  return (
    <div className="split">
      <div>
        <h1>Verify remote attestation</h1>
        <p>
          Run the verification script locally before entering credentials. Because an untrusted
          server controls its own web interface, attestation must be checked on your own machine.
        </p>
      </div>
      <div>
        <pre tabIndex={0}>
          <code>{`git clone ${REPOSITORY}
cd ${REPOSITORY.split("/").at(-1)}
node tools/verify.ts https://${host}`}</code>
        </pre>
        <p>
          Requires Node.js 24 or newer with no external packages. When verification succeeds, the
          script prints <strong>VERIFIED</strong> and starts a local HTTP proxy pinned to the
          attested TLS public key. Access the site exclusively through that{" "}
          <code>http://localhost:...</code> URL so the upstream server cannot be substituted after
          verification. If verification fails or is <strong>INCOMPLETE</strong>, do not enter
          credentials.
        </p>

        <p>
          The policy it compares with is the one published in the repository.{" "}
          <a href={`${REPOSITORY}/actions/workflows/rebuild.yml`}>GitHub Actions</a> rebuilds every
          published deployment from its source commit and signs the result if the policy is the
          same. The script shows that commit.
        </p>

        <section className="section">
          <h2>What attestation verifies</h2>
          <dl className="terms">
            <dt>AMD SEV-SNP hardware isolation</dt>
            <dd>
              Validates the AMD certificate chain and confirms the container runs inside encrypted
              VM memory with host debugging and migration disabled.
            </dd>
            <dt>Container image and configuration</dt>
            <dd>
              Checks that the hardware-signed launch policy hash matches the published container
              layers, startup command, and environment rules, which can be reproduced from source.
            </dd>
            <dt>End-to-end TLS termination</dt>
            <dd>
              Confirms the active TLS connection&apos;s public key is bound inside the attestation
              report and terminates inside the confidential container.
            </dd>
            <dt>Sealed storage key</dt>
            <dd>
              Verifies hardware-signed genesis evidence showing the storage encryption key was
              generated inside the TEE and can only be released to the same policy hash.
            </dd>
            <dt>Append-only submission ledger</dt>
            <dd>
              Submissions are recorded in a purge-protected Key Vault ledger before unlocking read
              access; if blob storage is rolled back or forked, the server detects the mismatch and
              halts document downloads. Drafts are recorded there too, so a team is warned if an
              older version is put back.
            </dd>
            <dt>Ephemeral portal credentials</dt>
            <dd>
              Once the running image hash is verified, credential handling can be audited directly
              in <code>src/lib/portal.ts</code>.
            </dd>
          </dl>
        </section>

        <section className="section">
          <h2>Trust boundaries and limitations</h2>
          <ul>
            <li>
              <strong>Document authenticity:</strong> Automated checks reject recycled past reports
              and unrelated files, but cannot guarantee a team uploaded its genuine report. All
              submissions are permanently attributed to the submitting team.
            </li>
            <li>
              <strong>Availability:</strong> The host operator cannot read encrypted VM memory or
              decrypt stored blobs, but can stop the container or delete storage.
            </li>
            <li>
              <strong>Hardware and cloud root of trust:</strong> Confidentiality relies on AMD
              SEV-SNP firmware, Microsoft&apos;s endorsed guest OS, and Azure Key Vault HSM key
              release.
            </li>
          </ul>
          <p>
            <a href={`${REPOSITORY}/blob/main/docs/security.md`}>
              Full threat model and security documentation
            </a>
          </p>
        </section>
      </div>
    </div>
  );
}
