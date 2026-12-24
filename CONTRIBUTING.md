# Contributing

Bug reports and pull requests are welcome. For anything bigger than a fix, open an issue first.

Follow the README to run it locally. That mode stores files in `./data/` without any hardware protection. Before you open a pull request, run:

```sh
pnpm lint
pnpm format
pnpm typecheck
pnpm test
pnpm test:e2e
```

Two things to keep in mind:

- The image has to build the same everywhere, so pin anything you add. See [reproducible builds](./docs/reproducible-builds.md).
- Test redaction with real PDFs. Text extracted from a PDF is often split in ways that a string in a test isn't.
