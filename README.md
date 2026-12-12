# Web Files

Check, edit and organize files and zips in the browser, for PCs where the file explorer isn't available. It is a static Vue site: files are handled in the browser and never sent to a server.

**Use it at https://kobebrandt.github.io/web-files/**

## What it does

- **Open files:** view or edit files and zips, then download the result.
- **Check Downloads:** look through your Downloads folder as a working copy. The originals don't change.
- **Add folder:** work directly in a folder or on a USB drive. The browser remembers added folders.
- **Zips:** open them like folders, add, rename, move, delete and edit what's inside, save, or extract. Password-protected zips work and keep their password.
- **Preview:** images, video, audio, PDF and text. Text files saved as UTF-8 can be edited, up to 512 KB.
- **Languages:** English and Dutch. The texts are in `src/i18n`.

## Good to know

- **Add folder** needs Edge or Chrome, and an `https` address or `localhost`.
- Browsers don't let a site change the Downloads folder itself. Subfolders and most other folders are fine.
- Deleting from an added folder is permanent. It skips the recycle bin.
- Copying never replaces a file. A duplicate gets a number, like `photo (2).jpg`.

### Full access to downloads on a managed PC

Let Edge save downloads in a folder that sites may open, then add that folder in Web Files. Use the [DownloadDirectory](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/downloaddirectory) policy, for example with `C:\KioskDownloads`.

## Development

Needs Node.js 22.18 or newer.

```sh
npm install
npm run dev        # start the development server
npm run test:unit  # run the tests
npm run build      # check types and build the site into dist/
```

Every push to `main` is tested and published to GitHub Pages. The contents of `dist/` also work on any other static web host. The build adds a content security policy that blocks the page from sending requests.

## License

[MIT](LICENSE)
