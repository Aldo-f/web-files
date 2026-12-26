# 7-Zip for the browser

`7zz.js` and `7zz.wasm` are 7-Zip 26.06, compiled to WebAssembly from the [official source](https://github.com/ip7z/7zip/releases/tag/26.06). The source isn't changed. The two files in `browser/` take the place of Linux headers that ask for the memory and the processor.

The license is the GNU LGPL with the unRAR restriction: the code for RAR may not be used to develop a RAR (WinRAR) compatible archiver. The texts are in `licenses/`.

## A new version

The workflow "7-Zip" looks for a new version every Monday, and fails when there is one. GitHub then sends an email.

1. Change `VERSION` and `SHA256` in `build.sh`. The SHA-256 is on the page of the release.
2. Push it to a branch and open a pull request. The workflow builds the program, and fails because it is another one than in this folder.
3. Download `7-zip` from that run, and put both files here.
4. Compare `DOC/License.txt` and `DOC/unRarLicense.txt` in the source with `licenses/`, and change the version there, in `licenses/plugin.ts` and in this file.

The workflow then builds it again, and only passes when the result is the same. That way everyone can see that the program comes from the official source.
