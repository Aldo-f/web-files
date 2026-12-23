# Contributing

Thanks for helping with Web Files. By taking part, you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Bugs and ideas

[Open an issue](https://github.com/KobeBrandt/web-files/issues/new/choose). Report security problems privately, as described in the [security policy](SECURITY.md).

For a larger change, open an issue first so we can discuss it before you put time into it.

## Set up

You need Node.js 22.18 or newer in the 22 series, or 24.12 or newer.

```sh
npm install
npm run dev
```

## Make a change

- Files must stay in the browser. Don't add anything that sends files or data to a server.
- Write code and identifiers in English.
- Put interface texts in `src/i18n`, and add them in every language there: English, Dutch, French and German. If you don't speak one, say so in the pull request.
- Add or update tests in `src/lib/__tests__` when you change something in `src/lib`.

Run the same checks as the pull request before you open it:

```sh
npm run test:unit -- --run
npm run build
npm run test:e2e
```

The last one opens the built site in Chromium and Firefox. Run `npx playwright install chromium firefox` once before it.

Your contribution is published under the [MIT license](LICENSE).
