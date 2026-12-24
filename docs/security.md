# Security

This is the threat model: what is protected, what you can check yourself, and what you still have to trust.

The main adversary is the operator. They own the Azure subscription, the storage account, the DNS name and the wake-up page, and they may be on a competing team. The others are teams that want to read without submitting, and ordinary internet attackers.

## Background

AMD SEV-SNP encrypts a virtual machine's memory with a key held inside the processor, leaving only ciphertext visible to the host. The processor also signs an attestation report measuring the VM's initial launch state. Azure Confidential Container Instances (ACI) runs the container inside an SEV-SNP VM whose **security policy** hashes every image layer, the startup command, and exact-match environment variable rules (preventing host injection of variables such as `NODE_OPTIONS`). The guest enforces this policy, and its SHA-256 digest is part of the hardware-signed report.

## What is protected

| What                                | How                                                                                                                                                                                                                                                                                                                                                                                          | Code                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Portal passwords                    | Used in memory to sign in to the portal, then dropped. Never stored or logged.                                                                                                                                                                                                                                                                                                               | `src/lib/portal.ts`                                                             |
| Original files                      | Redacted in memory. Only the redacted version is stored. Text that can't be seen on the page, such as text under a black box or outside the page, is dropped, so it can't be copied out either. Where letters lie on top of each other, only what the picture shows is kept. The encrypted draft remembers such text until the team submits, so that names added later are found in it, too. | `src/lib/submissions/service.ts`, `src/lib/redaction/`                          |
| Stored documents and state          | AES-256-GCM. Each blob is bound to its path, so the operator can't swap one for another.                                                                                                                                                                                                                                                                                                     | `src/lib/seal.ts`                                                               |
| The storage key                     | Generated inside the container on first boot and imported into a Key Vault HSM. Its immutable release policy allows release only to an SEV-SNP container without debugging or migration, with the same policy hash and a guest at security version 100 or later. Only the main process gets it, and gives the app one secret made from it.                                                   | `server/master-key.ts`, `server/key-vault.ts`, `server/tee.ts`                  |
| A key planted by an operator        | The hardware signs a "genesis" record when the key is made. Every boot checks that the released key matches it and that the same policy made it, and refuses to start otherwise.                                                                                                                                                                                                             | `server/master-key.ts`                                                          |
| Traffic                             | TLS terminates inside the container. The private key is derived in memory from the storage key and never persisted to disk.                                                                                                                                                                                                                                                                  | `server/gateway.ts`, `server/tls.ts`                                            |
| Storage rollback / shadow instances | Before a submission unlocks read access, it is recorded as a new version of a purge-protected Key Vault secret (which even the vault owner cannot edit, delete, or roll back). Because the attested policy hardcodes the vault name, all instances share the same append-only ledger; if blob storage diverges from the ledger, the app halts document serving.                              | `src/lib/ledger/`                                                               |
| Draft rollback                      | The latest version of each draft is recorded in the vault, too. If the operator puts an older one back, for example with fewer redactions, the team sees a warning and has to review every file again.                                                                                                                                                                                       | `src/lib/ledger/draft-log.ts`                                                   |
| Isolation inside the container      | The web app, each worker that opens a PDF, and the browser that opens the portal run as different users. A worker or browser that gets hacked can't read the memory of the app or of another team's worker, or ask the hardware for a report. Anything it leaves running is stopped.                                                                                                         | `server/app-process.ts`, `src/lib/run-in-worker.ts`, `server/portal-browser.sh` |
| Who can read                        | Only a team that has submitted, until every team on the roster has. Team identity comes from a portal login. Access keys are 256-bit random values, stored as hashes.                                                                                                                                                                                                                        | `src/lib/submissions/service.ts`                                                |
| Unintended final release            | The review UI warns the last remaining team that submitting will trigger public release. The server rejects the final submission unless the request explicitly acknowledges that warning (preventing a stale tab opened earlier from triggering release) and rejects outdated draft versions.                                                                                                | `src/lib/submissions/service.ts`                                                |
| Password guessing                   | After 10 failed portal sign-ins for a username within 10 minutes, more are refused.                                                                                                                                                                                                                                                                                                          | `src/lib/submissions/limits.ts`                                                 |
| Stuck or oversized uploads          | 4 uploads at once, 130 MB per request and 40 MB per file. An upload that sends nothing for 20 seconds is dropped.                                                                                                                                                                                                                                                                            | `server/gateway.ts`, `src/lib/http/form.ts`                                     |

The key record (`genesis.json`) and the TLS certificate are stored unencrypted because they are public.

After release, copies go to a public storage container with a `manifest.json` of SHA-256 hashes. The operator controls that container, so those copies and the manifest can be altered. The library in the app still reads the encrypted originals.

## What a verifier checks

```sh
git clone https://github.com/Adamkadaban/codi
cd codi
node tools/verify.ts https://<host>
```

Requires Node.js 24 with no external dependencies. It verifies cryptographic signatures before reading claims from the evidence and strips terminal control characters from output. Specifically, it verifies that:

1. The report chains back to an AMD root key pinned in source, with SEV-SNP debugging and migration disabled.
2. The guest operating system is endorsed by Microsoft at security version 100 or later.
3. The report includes the random nonce just sent by the verifier, preventing replay.
4. The report binds the TLS public key of the active connection, preventing MITM interception.
5. The storage key was generated inside the TEE under the same security policy, and Microsoft's shared attestation service decides on its release, not one that the operator runs.
6. The security policy has no extra commands, settings or access. A variable such as `NODE_OPTIONS` could run other code in a genuine image, so everything except the image and its eleven settings has to match a template in the script. This says nothing about the image itself.
7. The running security policy hash matches the policy published for that address in `deployments/`, or the one you pass with `--policy`.

8. The CPTC portal is the one in the config file of that season. The server types passwords only into the sign-in page that this portal leads to, which may belong to the organizer's own sign-in service.

The result is one of these:

- `VERIFIED`: all checks passed, and either GitHub rebuilt the policy from its commit or you passed your own with `--policy`.
- `VERIFIED (demo)`: the same, but for a demo. It has a mock portal and a vault that can be erased, so don't use real passwords or documents.
- `INCOMPLETE`: the server runs the published policy, but nobody has confirmed that it comes from the source code. Wait for the `rebuild` workflow, or [rebuild it yourself](./reproducible-builds.md).
- `NOT VERIFIED`: a check failed. Don't sign in.

Unless `--check-only` is passed, the script stays running as a local HTTP proxy at `http://localhost:...`. **Access the site only through that localhost URL.** The proxy pins the attested TLS public key on every upstream connection regardless of DNS or CA certificates; if the upstream server's key changes, the proxy returns `Blocked` without forwarding request data. Keep the process running while using the site (Ctrl+C to exit).

With `--check-only`, the script exits with code 0 immediately after verification. Exit code 1 indicates a failed check. Exit code 3 indicates that the result is incomplete or that no policy is published for that address, and then the local proxy is not started.

A matching policy proves the server is running the container image and settings described by that policy file. To tie it to the source, the `rebuild` workflow builds each published deployment again from its commit on GitHub's machines, and signs a statement if it gets the same policy. The script checks that signature, and that it came from that workflow on `main`, and shows the commit. This relies on GitHub and on the owner of the repository, who could change the workflow to sign something else. To rely on neither, [rebuild it yourself](./reproducible-builds.md).

The web app's `/verify` page only displays CLI instructions rather than checking attestation in the browser, because an untrusted server controls the web UI it serves.

## What isn't covered

**Halting the site via ledger mismatch.** Because of the Key Vault ledger, the operator cannot boot a second instance against old or snapshotted blob storage to read submissions secretly. Any divergence between blob storage and the ledger (including if the operator writes a bogus secret version directly) causes the app to halt document downloads and show an error on every page. An operator can trigger a visible denial of service, but cannot silently unlock submissions.

**Fabricated submissions.** Uploads are validated locally inside the container against phrase fingerprints of previously published CPTC documents and by a small language model that runs there too. The container downloads the model file once and checks its hash, but never sends any text out. Validation rejects recycled past reports (even with client names altered) and obviously unrelated files (such as academic papers or slide decks uploaded in a report slot), but cannot distinguish a genuine report from a plausible fabrication. Ambiguous files are accepted with a warning note visible to all teams, since a false rejection would lock out a legitimate team. Deterrence relies on attribution: submissions are irreversibly published under the team's name (individual portal usernames are not recorded), scoring feedback is uploaded as well unless the config takes it from the portal, and any document with more than 25% of its text redacted is flagged so a team cannot pass validation with a real report and then redact the body.

**OCR limitations on embedded images.** Screenshots, scanned pages, and vector/outlined text are scanned with local OCR inside the container. Fuzzy matching tolerates minor recognition errors, but very small or blurry text, handwriting, and non-text identifiers (faces, logos) can be missed. On synthetic screenshot benchmarks, 1 of 631 identifiers remained readable at normal resolution, and 8 of 316 after heavy downscaling and compression. The review UI lists pages where several lines were hard to read and requires teams to review every document before submitting, where they can redact individual words or draw redaction boxes.

**Names and other identifiers.** Automatic detection covers emails, common phone number formats, US Social Security numbers, and the custom terms a team lists. Matching spans form fields, visible annotations, and line wraps, while ignoring case, accents, and apostrophe/hyphen variants. Unusual line breaks (such as an email split mid-local-part or a phone number split mid-group without a separator), nicknames, and misspellings outside OCR fuzzy matching can still be missed. Each page is searched separately, so a name split across two pages is missed too.

**Denial of service.** The operator can stop the container or delete storage or keys. Portal sign-ins run one at a time, with at most 30 in line, so a stranger who keeps sending wrong passwords can hold up everyone else. There is no limit per address, because Azure can hide where visitors come from. External users can also saturate upload slots, trigger the 10-minute per-username lockout after 10 failed portal logins, or incur compute charges (roughly $2/day by keeping the container active, and up to $2.40/day by polling the wake-up endpoint continuously). Only complete requests carrying browser fetch headers reset the idle timer, which filters out routine internet scanners. By design of the all-or-nothing rule, if any rostered team never submits, automatic public release never triggers.

**The wake-up page.** Hosted as a static page in the operator's storage account and not covered by attestation. Because the operator could modify it to redirect elsewhere (and it redirects to the public hostname rather than your local proxy), use it only to wake a stopped container, then run `tools/verify.ts` locally.

**Bypassing the local proxy.** Opening the public HTTPS URL directly weakens verification: standard browser TLS only checks for a CA-trusted certificate, and because the operator controls DNS, they could repoint the hostname to a different server with a valid certificate after you verify. Accessing the app through the verifier's key-pinned local proxy prevents post-verification server substitution.

**Trust in AMD, Microsoft and Let's Encrypt.**

- AMD: that SEV-SNP hardware isolation holds and AMD's signing keys remain uncompromised. The verifier does not check the processor's firmware version, certificate expiry or revocation, so hardware with a known flaw would still pass. It also can't tell whether the machine is in Azure's data center or somewhere the operator can touch it.
- Microsoft: signs the guest OS and sidecar infrastructure container allowed by Confidential ACI policies, operates Key Vault and Microsoft Azure Attestation for HSM key release, and receives the key during initial import. Compromise of those services could expose stored documents.
- Let's Encrypt (and browser-trusted CAs): trusted only if accessing the public HTTPS URL directly. Neither `tools/verify.ts` nor its local key-pinned proxy relies on CA trust.

**The CPTC portal.** Team identity delegates directly to the CPTC portal: anyone able to sign in as a team on the portal can rotate that team's access key and read whatever submissions that team can access. Replaced keys are not recorded in the vault, so an operator who has an old key and restores old storage could use it again, as long as the ledger still matches.

**Application bugs.** Attestation proves which container image is running, not that the code is free of vulnerabilities. Each PDF is processed in a short-lived worker that runs as its own user, without access to the storage key (stopped after 10 minutes for redaction and 8 minutes for validation). The browser that opens the portal also runs as its own user, but without Chromium's sandbox. Both can still reach the network and the container's Azure identity, so a hacked one could delete encrypted files or add a false ledger record, which would halt the site. The web app itself starts these processes and holds the key to the stored documents, so a bug that lets someone run code in it would expose everything.

**The latest minute.** Reads compare the storage with the ledger at most once a minute, so for up to 60 seconds after a change, the app can work with what it read before. Submitting always checks first.

## What the operator can see

- Container logs: startup events, and the type and place of errors. Messages of errors from handling uploads are left out, because they could quote a document.
- Network traffic timing and payload sizes. The app does not log client IP addresses, though Azure's networking layer observes them.
- Blob names, sizes and timestamps. Names contain a hash of the team name, so the operator can tell which team uploaded and when.
- How many teams have submitted. This is public. The number of versions in the vault also shows how often each team changed its draft.
- Deleted or replaced encrypted blobs, which Azure keeps for 14 days. If the server stops in the middle of a change, it can leave an unused one behind.
