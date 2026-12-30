# Contributing to Towercab

Thanks for looking. Towercab is Software Factory as Code: the engine that runs the factory each user
writes as a flow file in their own repository. It is built for one owner and used daily, so small,
well-explained changes are the easiest to take in. By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Towercab or your factory

Towercab ships no house flow. A change that only one flow needs is a setting, prompt, script or
plugin in that user's factory, not a change here; [specs/README.md](specs/README.md) says how to tell.

## Specs first

The files in `specs/` say what Towercab does, and the code follows them. A change in behaviour starts
with a requirement row: add or change it in the right file, with the test titles that will verify it.
[specs/README.md](specs/README.md) explains the format. A change that alters no behaviour (a refactor,
docs, CI) needs no row.

## Set up and check

```bash
npm ci
npm run check
```

`npm run check` runs the type check, builds the page, and runs every test and the end-to-end run of
the delivery example. Towercab runs TypeScript straight from the checkout on Node 24, so only the
page has a build step (`npm run build`).

`npm run typecheck`, `npm test` (unit and integration tests) and `npm run test:e2e` (the delivery example driven
to its end with mock agents) run parts of it.

## Where things are

- `src/config/` reads and validates the flow file.
- `src/engine/` is the engine, the operator actions and the agents' tools.
- `src/metrics.ts` measures how flows do.
- `src/server/` is the local HTTP and WebSocket API.
- `src/cli/` is the `tcb` command.
- `ui/` is the page (Preact), and `desktop/` is the window of `tcb app`.

## Tests

Tests are hermetic: temporary folders, local git repositories and mock agents. A test never uses
the network, GitHub or a real Claude session. A test's title is the name the spec row lists under
`Verified by`, and a test checks that every such name exists.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat(ui): …`, `fix(engine): …`,
  `docs(specs): …`.
- Keep pull requests small, one idea each, and commit in small steps.
- Say in the description what changes, why, and what a reviewer should look at.

## License of your contribution

Towercab is licensed under the [MIT License](LICENSE). By opening a pull request you agree that your
contribution is licensed under the same terms, and you confirm that you have the right to
contribute it.

## Security

Do not report a vulnerability in an issue or a pull request. Follow [SECURITY.md](SECURITY.md) and
report it privately through GitHub.
