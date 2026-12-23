# Web Files

[![Deploy to GitHub Pages](https://github.com/KobeBrandt/web-files/actions/workflows/deploy.yml/badge.svg)](https://github.com/KobeBrandt/web-files/actions/workflows/deploy.yml)
[![Website](https://img.shields.io/website?url=https%3A%2F%2Ffiles.kbrandt.dev&label=files.kbrandt.dev)](https://files.kbrandt.dev/)
[![License: MIT](https://img.shields.io/github/license/KobeBrandt/web-files)](LICENSE)
[![Vue 3](https://img.shields.io/badge/Vue-3-4FC08D?logo=vuedotjs&logoColor=white)](https://vuejs.org/)
[![TypeScript 6](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

Check, edit and organize files and zips in the browser, for PCs where the file explorer isn't available. It is a static Vue site: files are handled in the browser and never sent to a server.

**Use it at https://files.kbrandt.dev/**

## What it does

### Open and organize

- **Open files:** view or edit copies of files and zips, then download the result. The originals don't change, unless you choose to replace one when you save.
- **Check Downloads:** look through your Downloads folder as a working copy. Editing or deleting here doesn't change the originals.
- **Add folder:** work on the real files in a folder or on a USB drive. Edits, moves and deletions happen on the PC itself. The browser remembers added folders.
- **Drop files and folders** on the page to open them, or to add them to the folder you're in.
- **Search** in the current folder, or also in its subfolders and zips.
- **Thumbnails:** switch between a list and a grid with small previews of your images.
- **Undo delete:** deleted files can be put back.

### Zips and other archives

- **Zips** open like folders. Add, rename, move, delete and edit what's inside, then save or extract. Password-protected zips work and keep their password.
- **Create a zip** from any selection.
- **Other archives:** `.7z`, `.rar`, `.tar`, `.gz`, `.bz2` and `.xz`, including `.tar.gz`. Edits are saved as a new zip. The limit is 500 MB of unpacked files.

### View and edit

- **Preview** images, video, audio, PDF and text.
- **Word and Excel:** a simple, view-only preview of `.docx` and `.xlsx` files.
- **Text:** edit files saved as UTF-8, up to 512 KB, with find and replace.
- **Images:** rotate, crop and resize JPG, PNG and WebP.

### Edit PDFs

- **Combine** PDFs, JPGs and PNGs into one PDF, in the order you choose. You can also turn a single image into a PDF. Details of a photo, such as the place and the camera, are left out.
- **Edit pages:** rotate, delete and reorder pages. Select a range with `Shift` and a click or an arrow key, or all pages with `Ctrl` + `A`.
- **Save pages as a new PDF**, such as `1-3, 5`.
- **Fill in forms** and save them. Calculations and checks in the form don't run.
- **Add text or a drawn signature** to a page. The signature is a drawing, not a certified digital signature.

### Check downloads

- **Suspicious files:** warns about programs, scripts and files that pretend to be something else, such as `invoice.pdf.exe`. This is a quick check of names and file types, **not a virus scanner**.
- **Checksums:** compare a file with the MD5, SHA-1, SHA-256, SHA-384 or SHA-512 checksum from a website, or with a list of checksums.

The site also works offline after the first visit, and is available in English, Dutch, French and German. The texts are in `src/i18n`.

## Browsers

| | Edge and Chrome | Firefox | Safari |
|---|---|---|---|
| The site | 111 | 115 | 16.4 |
| Edit pages, and add text or a signature to a PDF | 147 | 144 | 26.2 |
| Add folder | yes, on Android from 132 | no | no |
| Save an edited WebP image | yes | yes | no |
| Check Downloads on a phone or tablet | 132 | 142 | 18.4 |

A number is the lowest version that has what the site uses, from MDN's browser data. Not every version was tried.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Arrow keys, Home, End | Move through the files |
| Enter | Open |
| Shift + arrow keys, Home, End | Select more or fewer files |
| Ctrl + A | Select everything |
| Esc | Clear the selection |
| F2 | Rename |
| Delete | Delete, with undo |
| Shift + Delete | Delete permanently from an added folder |
| Backspace | Go up one folder |
| Ctrl + F | Find and replace, in the text editor |
| Ctrl + S | Save, in the text editor |

On a Mac, Cmd works in place of Ctrl.

## Good to know

- **Add folder** needs Edge or Chrome, and an `https` address or `localhost`.
- Browsers don't let a site change the Downloads folder itself. Subfolders and most other folders are fine.
- Files you delete from an added folder move to `Web Files - Deleted` at the top of that folder. They take up space until you delete them there. When you select everything and delete it, that folder stays.
- Deleting in `Web Files - Deleted`, or with Shift + Delete, is permanent and skips the recycle bin.
- The browser hides some files from sites, such as `.dll`, `.ini` and `.lnk`, and symbolic links. They are missing from copies, zips and lists. When you move, rename or delete a folder that has them, they stay where they are and you get a message.
- Browsers don't let a site make a `.git` folder. A project folder that has one can't be moved, renamed or put in `Web Files - Deleted`, and a copy of it misses that part.
- PDFs with a password can't be edited or combined. Editing a PDF with a digital signature makes that signature invalid.
- Combined PDFs lose their bookmarks, and forms may no longer be fillable. With more than one PDF, the structure for screen readers (headings, reading order and descriptions of pictures) is lost too. Files that are attached to a PDF, such as the data of an electronic invoice, are in the combined PDF too, and the app tells you so. The mark for archiving (PDF/A) is lost.
- Pages saved as a new PDF keep that structure, but not the bookmarks, attachments, scripts, author and digital signatures of the original.
- Text and drawings that you add in the PDF viewer of the browser are only saved with the download button inside that viewer. Older Adobe forms (XFA) can't be filled in here.
- When the browser can't show PDFs itself, the preview has pictures of the pages, without working links or text to select.
- Text added to a PDF can only use Western European characters.
- Page thumbnails of a PDF can miss some fonts. When a picture can't be shown, the page says so. The saved PDF still has them.
- When a USB stick is pulled out during a copy, empty files can stay behind. The app names them when you open that folder again, and offers to remove them.
- Copying never replaces a file. A duplicate gets a number, like `photo (2).jpg`.

### Full access to downloads on a managed PC

Let Edge save downloads in a folder that sites may open, then add that folder in Web Files. Use the [DownloadDirectory](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/downloaddirectory) policy, for example with `C:\KioskDownloads`.

## Development

Needs Node.js 22 from 22.22.2, 24 from 24.15, or 26 and newer.

```sh
npm install
npm run dev        # start the development server
npm run test:unit  # run the tests
npm run build      # check types and build the site into dist/
```

Every push to `main` is tested and published to GitHub Pages. The contents of `dist/` also work on any other static web host. The build adds a content security policy that blocks the page from sending requests.

### Give the site its own address

Put the site on its own domain or subdomain, such as `files.example.com`, and not in a folder next to other sites. A browser shares its storage between everything on one address. Every other page there could read which folders people added, and use the access they gave.

Two copies of this site in different folders of one address also share the list of added folders. Each keeps its own files for working offline.

## License

[MIT](LICENSE)

Support for `.7z`, `.rar` and the other archives besides zip comes from [7z-wasm](https://www.npmjs.com/package/7z-wasm), a build of 7-Zip with its own license: GNU LGPL with the unRAR restriction. That code may not be used to develop a RAR (WinRAR) compatible archiver.
