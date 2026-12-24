# Reproducible builds

Remote attestation verifies that a server is running under a specific security policy hash. This guide shows how to verify that the published policy hash builds reproducibly from the source repository, using only the two files in `deployments/` and no Azure account.

## What GitHub Actions checks

The [`rebuild` workflow](https://github.com/Adamkadaban/codi/actions/workflows/rebuild.yml) runs when a file in `deployments/` changes, and once a week. For each deployment it:

1. checks out the commit named in `deployments/<name>.json`, which must be on `main`
2. builds the image and generates the policy
3. fails if that isn't the published policy
4. signs a statement with the commit and the policy hash, which goes into a public log. This job runs nothing from the rebuilt commit.
5. runs `tools/verify.ts` against the server, if it is awake

`tools/verify.ts` looks up that statement, checks its signature and shows the commit. It only accepts statements that `rebuild.yml` made on `main`, on a machine of GitHub's. Without one, the result is `INCOMPLETE`. To do the same with a recent GitHub CLI, which also checks the public log:

```sh
base64 -d < deployments/<name>.policy > policy.rego
gh attestation verify policy.rego --repo Adamkadaban/codi \
  --signer-workflow Adamkadaban/codi/.github/workflows/rebuild-deployment.yml --source-ref refs/heads/main \
  --predicate-type https://github.com/Adamkadaban/codi/rebuild/v1
```

This relies on GitHub, and on the owner of the repository not having changed the workflow to sign something else. The rest of this page is for checking without either.

## Rebuild it yourself

You need Docker with buildx, Python 3, and the Azure CLI with the pinned policy tool:

```sh
az extension add --name confcom --version 2.0.1
```

Check out the commit named in `deployments/<name>.json`, and take the deployment files from `main`, where they are committed afterwards:

```sh
git clone https://github.com/Adamkadaban/codi
cd codi
git checkout <commit>
git checkout origin/main -- deployments
```

Build the image and generate the policy:

```sh
deploy/build.sh image.tar
deploy/policy.sh image.tar deployments/<name>.json rebuilt.policy
```

Use `policy.sh` rather than `az confcom` directly. It passes the policy through `deploy/anchor-policy.py`, which makes each environment pattern match the whole string. Older guests matched them anywhere in a string, so the host could have added variables of its own. The extra step changes the hash.

`policy.sh` prints the policy's SHA-256. It should match the published file and the hash that `tools/verify.ts` prints for the live server:

```sh
base64 -d < deployments/<name>.policy | sha256sum
cmp rebuilt.policy deployments/<name>.policy && echo same
```

If they match, the server runs the code you just built, with the settings in `deployments/<name>.json`. `policy.sh` refuses settings that Codi doesn't use, but read that file too, especially `CD_PORTAL_URL`. To see what the policy covers, decode it with `base64 -d`.

The `reproducible` job in the `test` workflow, which is started by hand, builds the image twice from scratch and fails if the results differ. Both builds run on one machine, so a rebuild on yours is a stronger check.

## Check the published image

The release workflow publishes signed build provenance (via GitHub Artifact Attestations / Sigstore) recording the commit and workflow that produced the image. With a recent GitHub CLI:

```sh
gh attestation verify oci://ghcr.io/<owner>/<repo>@sha256:<digest> --repo <owner>/<repo>
```

This is a shortcut that trusts GitHub instead of your own rebuild.

`build.sh` prints the image's config digest. That differs from the `@sha256:` manifest digest in the image reference, which hashes the compressed layers. To compare it with a published image, inspect `config.digest` in:

```sh
docker buildx imagetools inspect --raw ghcr.io/<owner>/<repo>@sha256:<digest>
```

## Why inputs are pinned

The policy hash covers every byte of every layer. If any package version or file timestamp drifts between builds, the layer hashes change and the security policy will no longer match.

| Input                                        | Pinned by                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| Base images and Microsoft's `skr` tool       | Digest, in `deploy/Dockerfile`                                                  |
| Debian packages, including Chromium          | A dated snapshot.debian.org archive (`DEBIAN_SNAPSHOT`)                         |
| npm packages                                 | `pnpm-lock.yaml`. The `latest` ranges in `package.json` don't affect the build. |
| Dockerfile syntax and BuildKit               | Digest, in `deploy/Dockerfile` and `deploy/build.sh`                            |
| The policy generator                         | Exact version, checked by `deploy/policy.sh`                                    |
| Timestamps                                   | `SOURCE_DATE_EPOCH=0` and `rewrite-timestamp`                                   |
| IDs and keys Next.js generates in each build | Constants, set in `next.config.ts`, the Dockerfile and `tools/finish-build.ts`  |

Pinned dependencies do not receive automatic security updates. Update them before a season opens, since changing the image mid-season [locks out existing stored data](./operations.md#change-the-code-or-settings).

## If the hashes differ

- Check that the checkout is clean and on the right tag. The build uses your working directory, including uncommitted changes.
- Check that you used the published `deployments/<name>.json`. Any changed setting changes the hash.
- Build again with `deploy/build.sh image.tar --no-cache`.
- To find the files that differ, run `python3 deploy/manifest.py image.tar` on your image and compare the output with the `image-manifest` file attached to the `test` workflow run.
- Compare the two decoded policies with `diff`. A difference in `layers` means the image differs. A difference in `env_rules` means a setting differs.

If you still can't reproduce it, treat the server as unverified and open an issue.
