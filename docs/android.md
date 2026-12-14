# Obelus on Android

The Android app reads and writes the same library folder as the desktop app. FolderSync (or any
sync app) keeps a copy of the folder on the phone. It has the computer's two ways of writing
notes: typing, and a pen (for phones with one), where handwriting is read on the phone by Google's
ML Kit instead of the computer's readers. What needs the computer's local models (turning an HTML
report into a PDF, reading maths written by hand) is left for the computer.

## What it does

- **Library**: every paper in the folder, with search through titles, authors and notes, the
  Reading / To read / Read filter, sorting, and the reading status (tap the status pill).
- **Adding papers** (+ in the library): an arXiv link or ID, a DOI or a title is looked up and its
  open PDF downloaded; otherwise the paper is listed by title only, as on the computer. **Choose a
  PDF or an HTML report** picks a file; a PDF is looked up from its first page, and its details are
  asked for when nothing is found. From another app, **Share** a PDF, a report or a link to Obelus.
- **HTML reports** added on the phone are kept as they are (`original.html`) and marked
  `todo: [report-pdf]` in `paper.md`; the library shows "waiting for the computer", and tapping one
  shows the report as a web page, read only. The computer makes its PDF (with its maths reader) the
  next time it lists the library, or at once when the paper is opened there; the mark is then
  removed and the paper can be marked and written on, on both.
- **⋯ on a paper**: **Details and tags** (title, short name, authors, year, link, tags with the
  library's tags offered while typing), **Find and download its PDF** for a paper listed by title,
  and **Delete paper**: its folder moves to `Obelus trash` at the top of the phone's storage, which
  is not synced, so FolderSync removes it on the computers (where it goes to their own recycle bin).
  Folders in Obelus trash are named with the day and removed after 30 days.
- **Menu** (☰ in the library): who the notes are saved as, the maps, reading the library again,
  and Settings, where **Colours** is Light, Dark or Same as phone (the default).
- **Reader**: pages fit the screen width. Pinch to zoom, and scroll sideways when zoomed in. Each
  margin note has a label on the page edge, on the side it was written, with its first words (the
  handwriting as the computer read it, or the typed text): tap it to read the note. The margins
  button shows the pages with their margins, as on the computer, with typed notes and handwriting
  drawn where they were written.
- **Pen mode** (the pen button at the bottom right of a paper, Settings → **Writing notes**, or
  offered the first time a pen touches a page in typing mode): as Pen mode on the computer. The
  margins are shown; the pen writes there, and writing left for a moment becomes a margin note,
  read by the phone (`ML Kit (phone)` in the note's engine). Writing on along a note carries it
  on. Underlining or circling printed text makes a mark (round displayed maths, an equation mark),
  and the writing that follows is about it; an underline on the next line extends it. A short
  tap of the pen opens what it lands on, as a finger does. A finger scrolls, pinches, selects text
  and taps; a hand resting on the screen while writing is ignored. The bar at the bottom right has
  the **eraser** (or the pen's eraser end, or its side button held down, also pressed partway
  through a stroke), **Undo**, and the keyboard to go back to typing. Settings → Writing notes →
  **Test the pen** shows how the phone reports the pen and its buttons, for a pen that does not
  do what is expected. The handwriting reader (about 20 MB) is downloaded once, when the
  phone asks; until then the writing is kept as ink and read later.
- **Sideways** (a phone, under 560 px high): the reader's bar is a column on the left, and the
  library's search, filters and sorting share one row under a short bar. On every
  screen the page keeps clear of the system buttons and the camera cut-out at the sides.
- **Side notes**: **A−** / **A+** in the bar make the text smaller or larger (kept on the phone for
  all side notes). Maths wider than the screen scrolls sideways on its own line.
- **Selecting text**: hold a word, then drag the two handles. Then **Mark**, **Note** (a typed
  margin note about the selection) or **Copy**.
- **Box marks** (the dashed box button): drag a box round a figure, a table or an equation. Round
  displayed maths it becomes an equation mark, with its number and LaTeX read from the paper's text
  as on the computer; otherwise a region. A picture of it is saved beside the notes
  (`regions/<id>.png`).
- **Marks**: tap a mark for **Add note**, its notes, or **Delete mark** (your own marks only).
- **Notes** (top-right button): every margin note of the paper, with what it is about, and the
  answers an agent wrote. Tap a note to go to its mark. Your typed notes can be edited and deleted.
  **Side notes** are listed, shown as Markdown with maths, and can be written and edited.
- Maths in notes: between `$` signs, as on the computer, with a live preview while typing.
- **Reading maps** (the button beside ☰), laid out the same way as on the computer. Pan with one
  finger, zoom with two (or the + and − on the map), fold and open groups (on the phone only), tap a
  paper to read it (a paper without a PDF is downloaded first); Back returns to the map. The
  **pencil** edits the map: tap boxes to select them and drag a selected box to move it (dropped
  inside a group it joins it, outside it leaves it); **Arrow** then tap the paper it goes to; tap an
  arrow to keep a suggested one or remove it; **Group**, **Ungroup**, **Remove** (from the map
  only), **Add papers** (from the library or looked up online) and **Undo**. Tap the map's name for
  the list of maps, **New map**, laying a map out automatically again, and deleting it (to Obelus
  trash). Maps and groups are not renamed, as on the computer.

## Whose notes the phone writes

On first start the app asks:

- **This phone's own notes** (recommended): kept in `people/phone-<id>/`. A sync can never
  overwrite them, because no other device writes there. The computers' notes still show on the
  phone (read only). To make them part of your account's notes, use Settings → Account → merge on
  the computer.
- **One of the identities in the library**, such as your Google account's `people/google-<id>/`.
  The notes are then shared with every computer signed in to it. The same `annotations.json` is
  then changed on two devices, so sync before and after reading on the phone. The app re-reads
  the file just before every save and changes only what you changed, but a sync client that
  copies an older file over a newer one can still lose edits made in between.

Menu → the account card, or Settings → Write as someone else, changes it later.

## Google sign-in

**Sign in with Google** (first start, the menu, or Settings → Account) uses Android's own account
picker. The phone then writes as `people/google-<id>/`, the same folder every computer signed in to
that account uses, so its notes are the account's. If this phone already had notes of its own, it
offers to move them into the account. Sign out goes back to the phone's own notes; the account's
notes stay where they are.

Without signing in you can still write as the account (Settings → Write as someone else): it is the
same folder, only nothing checks it is yours. To show the account by name, a computer signed in to
it writes `people/<account id>.json` (name and email) at the top of the library whenever it opens
the library; FolderSync brings it to the phone.

Sign-in needs two OAuth clients in the **same Google Cloud project** as the desktop's
`google-client.json` (APIs & Services → Credentials → Create credentials → OAuth client ID):

1. **Android**: package `io.github.pawcharz.obelus`, and the SHA-1 of the key that signs the APK.
   For a debug build made on this computer that is the debug key's
   (`keytool -list -v -keystore %USERPROFILE%.androiddebug.keystore -alias androiddebugkey -storepass android`).
   APKs built by CI are signed with a different key; add its SHA-1 as another Android client, or
   sign-in fails for them.
2. **Web application**: no redirect URIs needed. Its client ID goes into
   `android/google-signin.properties` (not committed):

   ```
   webClientId=1234567890-abc.apps.googleusercontent.com
   ```

Then `npm run android:build`. A build without that file shows "Google sign-in is not set up in this
build" instead of the button. If the consent screen is in testing mode, the account must be one of
its test users.

## FolderSync

- Sync the library folder **both ways**.
- Add a filter that **excludes** file names containing `.tmp-`. Both apps write a temporary file
  and rename it, so a sync never sees half a file; the temporary ones should not be synced.
- Obelus reads the library again every time it comes back to the front, so sync, then switch
  back to Obelus.

## File access

The app reads the folder in place, so Android must allow **All files access** for it (asked on
first start; Android Settings → Apps → Obelus → Permissions → Files otherwise). That permission
is fine for an app you install yourself; Google Play rarely allows it, so a Play release would
need the system folder picker instead.

## Building

Needs Node (see CLAUDE.md), a JDK 21 and the Android SDK (platform 37, build tools). On the dev PC
they are in `%USERPROFILE%\.local\jdk` and `%USERPROFILE%\.local\android-sdk`, which
`scripts/android-gradle.mjs` finds by itself.

```
npm run android:build     # web part, Capacitor sync, debug APK
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. Install it with
`adb install -r <apk>` or by copying it to the phone.
It holds ML Kit's handwriting reader for every processor type (about 50 MB). For a phone only,
`node scripts/android-gradle.mjs assembleDebug -PphoneOnly` after it keeps the 64-bit ARM one,
compresses it and shrinks the code (R8), about 10 MB: small enough to upload anywhere. It does not
run on the x86 emulator; `-Pshrink` shrinks the code of the full APK, to try the shrinking there.
Shrinking removes classes found only by name; `android/app/proguard-rules.pro` keeps those found
so far (Capacitor, ML Kit, WorkManager's database). A crash on start in a shrunk build most likely
means one more.

### Releasing

A release APK goes on the public repo's GitHub release, beside the desktop installers. It is signed
with the release key, which never changes: phones only take an update signed with the same key (so a
phone with a debug build has to uninstall it once). Keep the key file and its passwords backed up
outside the repo; a lost key means a new app for everyone.

1. Once: make the key, outside the repo, and type its passwords when asked:

   ```
   keytool -genkeypair -v -keystore %USERPROFILE%\.android\obelus-release.jks -alias obelus -keyalg RSA -keysize 4096 -validity 36500
   ```

2. Once: `android/keystore.properties` (ignored by git) names it:

   ```
   storeFile=C:/Users/<you>/.android/obelus-release.jks
   storePassword=...
   keyAlias=obelus
   keyPassword=...
   ```

3. Each release: `npm run android:sync`, then `node scripts/android-gradle.mjs assembleRelease -PphoneOnly`.
   The APK is `android/app/build/outputs/apk/release/app-release.apk` (about 8 MB, 64-bit ARM
   phones); rename it `Obelus-<version>.apk` and add it to the draft release
   (`gh release upload v<version> Obelus-<version>.apk -R Pawcharz/obelus-paper-reader`).

The version shown in Android's app info is `package.json`'s, with the commit count after it, as
`0.4.0 (180)`; the commit count is also the version code, which rises with every commit. Phone
sign-in needs the release key's SHA-1 as an Android client too (see above).

`npm run mobile:dev` serves the phone UI in a desktop browser (port 5199) on a library folder of
this computer, `OBELUS_MOBILE_LIBRARY` or `%USERPROFILE%\.local\obelus-test-library` by default:
use a **copy** of the library there, as the preview writes to it.

## Code

- `src/shared/storage/`: the paper and map stores, shared with the desktop, on a small
  file-system interface (`fs.ts`). The desktop gives them Node's fs (`src/main/storage/nodeFs.ts`).
- `src/shared/addPaper.ts` and `src/shared/lookup/`: adding papers and looking them up, shared with
  the desktop. On the phone, web requests and downloads go through `IncomingPlugin.java` (the page
  cannot make them itself), which also takes files shared to the app and opens the file picker.
- `src/shared/mapLogic.ts` and `mapLayout.ts`: the map rules and layout, shared with the desktop.
- `src/shared/theme.css`: the colours, one palette for both apps; change them there. The phone
  adds only its larger touch sizes and a dark version of the palette (`src/mobile/styles.css`,
  `:root[data-theme='dark']`, set by `src/mobile/theme.ts` from Settings → Colours). The page draws under Android's status and navigation bars (SystemBars
  `insetsHandling: 'css'` in `capacitor.config.ts`) with dark strips behind them; on WebViews before
  140 Capacitor pads the page instead and the strips are the window background
  (`android/app/src/main/res/values/colors.xml`, kept equal to the palette's dark bar colour, which
  is the same in light and dark so it matches whatever Colours is set to).
- The icon and start screen are the desktop's logo (`resources/obelus-icon.svg`), redrawn as an
  Android vector: `android/app/src/main/res/drawable/ic_obelus_foreground.xml` on the logo's navy.
- Pen mode: `src/mobile/reader/penLogic.ts` (strokes into notes, the eraser, and changes kept as
  diffs, which are saved on the files as they are when written and undone with their opposite),
  using the desktop's rules in `src/shared/inkLogic.ts`; `ReaderScreen.tsx` takes the pen's
  events; `handwriting.ts` and `HandwritingPlugin.java` read the writing with ML Kit's digital
  ink recognizer (English).
- `src/mobile/`: the phone UI. `platform/` holds the file access: `androidFs.ts` (the app),
  `devFs.ts` (the browser preview).
- `android/`: the Capacitor project. `LibraryFilesPlugin.java` is the app's own plugin for the
  library's files: absolute paths, atomic writes, All files access.

## Tested so far (8 Dec 2026)

On an emulator (Pixel 7, Android 15, WebView Chrome 124) with a copy of the library pushed to
`/sdcard/FolderSync/Paper Library`: All files access, the folder picker, the identity choice, the
library list and search (including note text), opening a paper, long-press selection and dragging
its handles, a typed note on it (written to `people/phone-…/annotations.json` in the desktop's
format), the notes list, margins view with the computers' ink, and Back. Later the same day: the
menu with the account card, the note labels, and the maps (layout, panning, folding a group, opening
a paper and coming back). Sideways scrolling when zoomed was checked in the browser preview with a
simulated pinch: both page edges can be reached. Not yet tried on a real phone, with FolderSync
running, with a real pinch (adb cannot pinch), or in dark mode on the device.

Also on 8 Dec, on the emulator: adding by arXiv ID (PDF downloaded), sharing an HTML report to the
app (kept with `todo: [report-pdf]`, shown read only), deleting a paper to Obelus trash, details and
tags (browser preview), a region and an equation mark by box (number, LaTeX and picture saved), and
map editing: selecting, moving a box out of a group, drawing, selecting and removing an arrow, Undo,
a new map with papers added from the library, grouping, deleting the map to Obelus trash, and
downloading a paper without a PDF from the map. The shared colours (library, reader, maps, the
menu in dark mode, the status bar strip). Not tried: the computer making a waiting report's
PDF (needs the desktop app running), and the system file picker (the pushed test file was not
indexed, so sharing was used instead).

Pen mode on 11 Dec, on the emulator with a simulated stylus (`adb shell input stylus motionevent`):
writing in the margin (the page does not scroll under the pen), the question to download the
reader, the download, the writing read as text ("hi"), an underline making a mark with the note
written next to it about it, saving and reopening, the eraser taking a whole note and Undo bringing
it back, a finger still scrolling, and a pen in typing mode offering Pen mode. Not tried: a real pen
(pressure, the S Pen's side button, the eraser end), a resting palm, and how well real handwriting
is read.

pdf.js needs built-ins older WebViews lack; `src/mobile/polyfills.ts` adds them, on the page and in
the worker. A blank page or "Could not open the PDF" on an older phone most likely means one more is
missing.

## Not on the phone

The computer's local models and their downloads: maths written by hand is read as words on the
phone; turning HTML reports into PDFs, which the computer does for reports added on the phone.
Of the computer's pen tools, the phone has the pen, the eraser and Undo; not the lasso, moving or
resizing ink, pen sizes, or linking a note to a mark afterwards.
