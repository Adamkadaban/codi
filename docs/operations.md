# Hosting Codi

Everything goes through `deploy/codi.sh`:

```sh
deploy/codi.sh up <name> [config]              # build, deploy and verify
deploy/codi.sh start|stop|status|logs <name>
deploy/codi.sh down <name>                     # delete everything
```

`<name>` names the deployment (2 to 20 lowercase letters, digits or hyphens). `[config]` is a file in `config/` without its `.json`. The default is `demo`, which comes with a fake portal.

| Variable        | Default  | Meaning                                                                                                                                |
| --------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `LOCATION`      | `eastus` | Azure region. Pass the same value to `down`.                                                                                           |
| `IDLE_MINUTES`  | `20`     | Stop the container after this long without visitors. `0` disables it.                                                                  |
| `IMAGE`         | not set  | Run this published image (`ghcr.io/...@sha256:...`, not a tag) instead of a private registry                                           |
| `PROTECT_VAULT` | `0`      | `1` makes the vault impossible to erase for 90 days. Always on outside the `demo` config, because the submission ledger depends on it. |
| `ACME_STAGING`  | `0`      | `1` uses Let's Encrypt's staging service, which browsers don't trust                                                                   |

## Prerequisites

- Azure CLI, signed in with `az login` as a user who can create resources and role assignments (Owner works)
- The pinned policy tool: `az extension add --name confcom --version 2.0.1`
- Docker with buildx, Node.js 24, pnpm, Python 3 and curl, on Linux or WSL
- In your clone: `pnpm install` and `pnpm exec playwright install --with-deps chromium-headless-shell`

## Run a demo

```sh
deploy/codi.sh up demo
```

This builds the image, creates a resource group called `cd-demo`, starts a mock CPTC portal and the app, publishes the wake-up page, and runs the verifier. It ends by printing the link to share, the site address and the policy hash.

The demo has three teams. Sign in as `team-alpha` / `alpha123`, `team-beta` / `beta123` and `team-gamma` / `gamma123`. The site warns visitors not to enter real credentials or documents.

Anyone who wants to verify your demo needs the `deployments/demo.policy` that `up` just wrote. Git ignores it, so send them the file and have them pass it with `--policy`.

Run `deploy/codi.sh down demo` when you finish. The mock portal does not stop when idle, and the registry is billed until it is deleted.

## Run a real season

All settings are in one file, `config/cptc.json`. It becomes part of the image, so it [can't change](#change-the-code-or-settings) once a team has uploaded.

1. **Make the repository public**, so teams can read the code they are about to trust. If you host from a fork, set `REPOSITORY` in `src/lib/site.ts` to it and turn on workflows in its Actions tab.
2. **Fill in `config/cptc.json`.** The address and sign-in form of the CPTC scoring portal are already there. Add:
   - `season`, such as `2026-27`.
   - `teams`: every Globals team, spelled as on the portal. Case and extra spaces don't matter. Files become public once every team on this list has submitted.
   - `clientNames`: the fictional client's name and any abbreviations. Files that never mention it get a warning. Leave it empty to skip this.

   ```json
   "season": "2026-27",
   "teams": ["Example University", "Another College"],
   "clientNames": ["Example Client", "EC"],
   ```

3. **Try it with your own portal account:**

   ```sh
   pnpm check-portal cptc
   ```

   It should print your team's name. If `(not in config/cptc.json)` follows, copy that spelling into `teams`. If it fails, it saves a screenshot of where it got stuck, which usually shows which [setting](#portal-settings) to fix. The settings for the scoring portal were taken from its public pages and have not been tried with a real account yet.

4. **Release.** Commit the file and push a tag that starts with `v`:

   ```sh
   git commit -am "feat: configure the season"
   git tag v1.0.0
   git push origin main v1.0.0
   ```

   The `release` workflow builds the image, pushes it to `ghcr.io` with signed provenance, and prints `image@sha256:...` in its summary. Then make the package public under Package settings on GitHub, because Azure pulls it without credentials.

5. **Deploy from a clean checkout of that tag.** The script builds the image locally to compute the security policy, and Azure refuses to start a published image that differs from it.

   ```sh
   git checkout v<version>
   IMAGE=ghcr.io/<owner>/<repo>@sha256:<digest> deploy/codi.sh up <name> cptc
   ```

6. **Commit the deployment files** to `main`:

   ```sh
   git switch main
   git add deployments/<name>.json deployments/<name>.policy
   git commit -m "chore: publish the deployment"
   git push origin main
   ```

   The verifier finds the policy there by the address of the site. Pushing them also starts the `rebuild` workflow, which checks on GitHub's machines that the tag really builds what you deployed. Wait for it to pass. Both files are public and contain no secrets.

7. **Share the wake-up link** that `up` printed, and ask teams to run the command on the Verify page before they sign in. See [security.md](./security.md#what-a-verifier-checks).

### Portal settings

Under `portal` in the config file:

- `url`: the portal's address without a path. It must use `https`.
- `loginPath`: the sign-in page. It may redirect to another site, and may ask for the password on a second page. Accounts with a second factor or a CAPTCHA don't work.
- `teamPath`: a page that shows the team's name.
- `feedbackPath`: a page with links to feedback as PDFs. Only needed if feedback comes from the portal.
- `selectors`: CSS selectors for `usernameInput`, `passwordInput`, `loginButton`, `teamName` and, with `feedbackPath`, `feedbackLink`. If `teamName` matches several teams, the one in `teams` counts. A feedback link that contains the word "regional" is regional feedback, and any other is Globals feedback.

### Documents

`documents` in the config file lists what each team must provide. `type` is `report`, `presentation` or `scoring-feedback`, and `stage` is `regional` or `globals`. `source` is `upload`, or `portal` for feedback that Codi should download. The CPTC portal shows feedback as a web page with a download button, so `config/cptc.json` asks teams to upload that PDF.

`config/past-documents.json` stores phrase-hash fingerprints of previously published CPTC reports and presentations. Uploads matching at least 50% of a past document's fingerprints are rejected. To add newer seasons, regenerate the file across all past seasons with `node tools/fingerprint-past-documents.ts <folder> > config/past-documents.json` (about one second per page; `<folder>` must include all seasons since the output file is overwritten).

## The wake-up page

The container exits when idle for `IDLE_MINUTES`, stopping compute billing. Only complete browser requests (`Sec-Fetch-Mode`) for pages or API routes reset the idle timer; `/api/status`, the verifier's attestation check, and automated internet scanners (which discover new deployments within minutes via Certificate Transparency logs) do not.

Because the container stops when idle, `up` publishes a static wake-up page in Azure Blob Storage. Visiting it triggers an Azure Logic App that starts the container if stopped and redirects once `/healthz` responds (typically around a minute). The Logic App has permissions only to read and start containers in the deployment's resource group and write to the public `status` container, where it leaves the state for the page.

ACI assigns a new public IP on every cold start, while DNS resolvers cache the previous record for up to five minutes (TTL). On cold starts, the wake-up page waits 40 seconds before polling the container hostname. Navigating directly to the container hostname while stopped can cache the stale IP before the new one is assigned.

Always share this link, not the site address:

```
https://<CD_STORAGE_ACCOUNT>.blob.core.windows.net/site/index.html
```

`CD_STORAGE_ACCOUNT` is in `deployments/<name>.json`. Anyone with the link can start the container, even after `deploy/codi.sh stop`. To keep it off, disable the `cd-wake` Logic App in the Azure portal.

The page is not covered by attestation. See [security.md](./security.md#what-isnt-covered).

## Permissions

`up` gives each part only what it needs:

- The app can read and write the `sealed` and `released` containers, and can add keys and records to the vault. It can't disable, delete or purge any.
- The mock portal can only pull its image. The placeholder that reserves the DNS name gets no permissions.
- The Logic App can start container groups in the whole resource group, because `up` deletes and recreates the app's own.
- You can write the wake-up page. As the owner of the subscription you can also give yourself more, which is why the app doesn't rely on any of this. See [security.md](./security.md).

## Costs

The production budget is $30 a month. The day-to-day target is about $1 a day.

| Item                                   | Price                  | When                               |
| -------------------------------------- | ---------------------- | ---------------------------------- |
| App container, 1 vCPU and 8 GB         | $0.084/hour            | Only while it runs                 |
| Season key (HSM-backed)                | $1/month               | Until `down`                       |
| Private registry                       | $0.17/day              | Until `down`, only without `IMAGE` |
| Mock portal container, 1 vCPU and 1 GB | See Azure's price list | Nonstop until `down`, demo only    |

Storage and the Logic App are billed by use and are not in these figures.

- $1 pays for about 12 hours of running, and the monthly budget for about 345.
- Running nonstop costs $2.01 a day, or about $60 in 30 days. That is over budget, so don't set `IDLE_MINUTES=0`.
- Most of the memory is for the model that checks uploads. A second vCPU would add $0.045/hour and make checks only about 12% faster.

`up` creates an Azure budget on the resource group (`monthlyBudgetUsd` in `deploy/infra.bicep`, $30 by default). Azure emails subscription owners at 50% actual spend and 100% forecasted spend; budget alerts are notification-only and do not automatically stop resources.

## Day to day

- `deploy/codi.sh status <name>` prints the container state. `Succeeded` means it exited cleanly after idle timeout.
- `deploy/codi.sh logs <name>` prints container logs (no documents or credentials are logged, and errors from handling uploads only by type and place).
- `node tools/verify.ts https://<host> --check-only` verifies attestation and exits. Omitting `--check-only` keeps the local key-pinned proxy running for browser access.
- The TLS certificate renews while the container runs, once it has less than 30 days left.
- A team that lost its key can issue a replacement under Sign in using a portal login, revoking the previous key.
- Drafts survive container restarts; teams can close the browser mid-review and resume later, including from another machine using their team key.

When the last team submits, the app copies every document to `https://<CD_STORAGE_ACCOUNT>.blob.core.windows.net/released/`, with an index in `manifest.json`. Those copies can be downloaded while the container is off. If the release is interrupted, it resumes on the next start.

## Change the code or settings

Any change to the image or to the settings in `deployments/<name>.json` produces a new policy hash. Because Key Vault's release policy pins the original hash and the app rejects keys created under a different policy, there is no in-place upgrade or data migration path: the same mechanism that prevents malicious image updates also blocks deploying routine fixes against existing data.

- **Before anyone uploads:** run `down`, make the change, and run `up` again. With a protected vault, the old vault can't be purged for 90 days, so use a new `<name>`.
- **After someone uploads:** the old data stays readable only by the old version. Either keep running it, or start again under a new name and ask every team to upload again.

Running `up` again with the same code and settings is safe and keeps the data. Changing only documentation, the wake-up page or `deploy/infra.bicep` does not change the hash.

## Teardown

```sh
deploy/codi.sh down <name>
```

This deletes the resource group and purges the key vault. **It also deletes the released documents**, so download them first if they should stay available.

With a protected vault, the purge is refused. The vault stays recoverable for 90 days and its name stays taken, so the same `<name>` can't be used again in that subscription until then.

`down` finds the resources from the name and the current subscription. Use the same subscription and `LOCATION` as for `up`.

## Troubleshooting

| Symptom                                                                             | Cause and fix                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `up` stops after "Building the image"                                               | Build output is hidden. Run `deploy/build.sh image.tar` to see the error.                                                                                                                                                                                                                                                                                                   |
| `up` stops after "Generating the security policy"                                   | Usually the wrong `confcom` version. Run `deploy/policy.sh image.tar deployments/<name>.json deployments/<name>.policy` to see the error.                                                                                                                                                                                                                                   |
| `up` prints logs and tries again                                                    | New role assignments take a few minutes to apply. It makes four attempts.                                                                                                                                                                                                                                                                                                   |
| "the app did not start"                                                             | Run `deploy/codi.sh logs <name>`. With `IMAGE`, check that the package is public and that you deployed from its tag.                                                                                                                                                                                                                                                        |
| "The season key was generated by different code"                                    | The code or settings changed. See [Change the code or settings](#change-the-code-or-settings).                                                                                                                                                                                                                                                                              |
| "The season key has no genesis record"                                              | The storage was deleted but the key was not. Data under that key is gone. Start again as above.                                                                                                                                                                                                                                                                             |
| The vault name is already in use                                                    | A deleted vault still holds it. Run `down` again with the original `LOCATION`, or use a new name if it was protected.                                                                                                                                                                                                                                                       |
| Browsers warn about the certificate                                                 | Let's Encrypt hasn't issued one yet. It issues at most five a week for the same address, so deploying often under one name uses them up. Until then the wake-up page can't open the site either. Another name has a limit of its own. The app retries every ten minutes, and the log says why. While testing repeatedly, use `ACME_STAGING=1` to stay clear of rate limits. |
| The verifier says "Different code is running"                                       | You have the wrong policy file, or the server isn't what was published. Teams should not sign in until you know which.                                                                                                                                                                                                                                                      |
| The verifier says "TLS connection does not terminate inside the attested container" | Something is intercepting TLS, such as a corporate proxy. Try another network.                                                                                                                                                                                                                                                                                              |
| "The CPTC portal did not respond as expected"                                       | The portal settings don't match the portal. Run `pnpm check-portal <config>` to see where it stops. Before any upload, fix the file and redeploy. After that it can't be fixed without starting again.                                                                                                                                                                      |
| "... is not one of this season's Globals teams"                                     | The roster spells the team differently from the portal. The same limits apply.                                                                                                                                                                                                                                                                                              |
| "Several teams are uploading right now" or "... doing this right now"               | At most 4 uploads run at once. They are redacted one after another, at about a second per page, and the form shows how many teams are ahead. Portal sign-ins run one at a time, with at most 30 in line. Try again in a few minutes.                                                                                                                                        |
| "Too many failed sign-ins for that account"                                         | 10 wrong passwords for that username in 10 minutes. Wait ten minutes. Other accounts on the team still work.                                                                                                                                                                                                                                                                |
| "The file check did not finish"                                                     | The model could not be downloaded from Hugging Face, or the check took over 8 minutes. The team can still submit. The log says why.                                                                                                                                                                                                                                         |
| An upload disconnects                                                               | No data arrived for 20 seconds; retry on a more stable connection.                                                                                                                                                                                                                                                                                                          |
| "This PDF could not be processed"                                                   | It may be damaged, or processing exceeded 10 minutes. Export a simpler or smaller PDF.                                                                                                                                                                                                                                                                                      |
| "... form fields or comments that could not be searched"                            | Print the PDF to a new PDF and upload that.                                                                                                                                                                                                                                                                                                                                 |
| The local proxy returns "Blocked"                                                   | If it reports a key change, the server no longer holds the attested TLS key: do not sign in until investigated. Otherwise the container likely stopped after idle timeout; open the wake-up link, then retry via the local proxy.                                                                                                                                           |
