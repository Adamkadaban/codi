<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/logo-dark.svg">
    <img alt="Codi" src="./docs/images/logo-light.svg" width="640">
  </picture>
</p>

<p align="center">
  Confidential computing app for CPTC Globals teams to share reports without trusting the host.
</p>

<p align="center">
  <a href="https://github.com/Adamkadaban/codi/actions/workflows/test.yml"><img alt="test" src="https://github.com/Adamkadaban/codi/actions/workflows/test.yml/badge.svg"></a>
  <a href="https://github.com/Adamkadaban/codi/actions/workflows/rebuild.yml"><img alt="rebuild" src="https://github.com/Adamkadaban/codi/actions/workflows/rebuild.yml/badge.svg"></a>
  <img alt="AMD SEV-SNP" src="https://img.shields.io/badge/AMD-SEV--SNP-7b2d8b">
  <img alt="made with vibes" src="https://img.shields.io/badge/made_with-vibes-ff69b4">
</p>

Codi (pronounced "Cody", short for coordinated disclosure) is a web app for CPTC Globals teams to exchange reports, slides, and scoring feedback. You can read other teams' files once you submit yours. When every team has submitted, all files become public.

Whoever runs the server is probably on a competing team, so Codi runs in an AMD SEV-SNP confidential container on Azure. The host can't read its memory or the stored files, and teams can verify which code is running before they sign in.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/editor-dark.png">
    <img alt="Redacting a report in the browser" src="./docs/images/editor-light.png">
  </picture>
</p>

Emails, phone numbers, SSNs, and any names you list are redacted automatically, including in screenshots. You review every page before submitting and can redact more in the browser.

## Verify a server

With Node.js 24:

```sh
git clone https://github.com/Adamkadaban/codi && cd codi
node tools/verify.ts https://<host>
```

If it prints `VERIFIED`, sign in through the `localhost` URL it gives you. The script also shows the commit that the server was built from. [GitHub Actions](https://github.com/Adamkadaban/codi/actions/workflows/rebuild.yml) rebuilds that commit and checks that the result is the same.

## Run locally

Requires Node.js 24 and pnpm.

```sh
pnpm install
pnpm exec playwright install chromium-headless-shell
pnpm portal   # mock CPTC portal, prints test accounts
pnpm dev      # in a second terminal, http://localhost:3000
```

## Deploy

To deploy a demo with a mock portal to your Azure subscription:

```sh
deploy/codi.sh up demo
deploy/codi.sh down demo   # deletes everything
```

For a real season, fill in [`config/cptc.json`](./config/cptc.json) and follow the [hosting guide](./docs/operations.md#run-a-real-season).

## Docs

- [Security](./docs/security.md): threat model, and what isn't covered
- [Hosting](./docs/operations.md): deployment, costs, and troubleshooting
- [Reproducible builds](./docs/reproducible-builds.md): check that a server runs this source code

## License

[MIT](./LICENSE). Not affiliated with CPTC.
