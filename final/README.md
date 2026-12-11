# Final exam

One page for the whole final exam: reading and listening are sections of the same page, shown as tabs.
Students move between them freely and submit once at the end; they then see their score.

- Student page: `https://albertcosmo.github.io/final/` (add `?c=84202` to show and record the class)
- Teacher page: `https://albertcosmo.github.io/teacher.html` (at the site root, so it can hold other teacher tools later)

What a student does:

1. **Student number.** With a roster, only listed numbers get in and the name comes from the roster; without one, the student also types their name.
2. **Headset check.** A short tune plays in the left ear, the right ear, then both. "I can hear it clearly" only works after the tune has played. "I cannot hear it" shows what to check.
3. **PIN.** The 6-digit PIN you show in class (teacher page, **Show large**).
4. **Check details, Start.** The exam gets one of the versions (A to D in the demo), at random but balanced within each class, and the clock starts.
5. **The exam.** Tabs for Reading and Listening, a clock, "All answers saved". The answers are saved to the server every 15 seconds and when the student changes section. Full screen; leaving the page (other tab, app or window, leaving full screen, reloading, closing the page) is recorded, and the third time the exam is submitted automatically (change this in Settings).
6. **Submit.** A summary lists unanswered questions; after submitting, the score is shown, in total and per section. When the time is up, the page submits by itself.

What you can do on the teacher page, for each student: **Pause**, **Resume**, **+5 min**, **Submit**, **Reopen** (a submitted exam comes back, paused) and **Reset** (start again from the beginning). Also **Pause everyone** / **Resume everyone** (for one class if a class is chosen), and **New PIN** / **Close**. Click a student's name to see their record. The page updates every 5 seconds.

## Moving a student to another computer

1. Press **Pause** on the student's row. Their clock stops. If their computer still works, wait until the row says **answers saved**.
2. On the new computer, the student opens the exam page and types their student number, checks the headset and types the PIN. The exam opens there, still paused, with the same version, all their answers and the same time left. (If the student does this before you press Pause, that page waits and continues by itself once you pause.)
3. The row now shows **PCs 2**. Press **Resume**. The old computer's page closes the exam by itself.

A reload on the same computer needs no PIN: the exam reopens with the answers (including any not yet sent), and the reload is recorded as leaving the page.

## Setting up, once

You need about 15 minutes. Use the Google account that should own the results.

1. Make a new Google Sheet, for example **Final exam**.
2. **Extensions > Apps Script.** Delete what is in `Code.gs` and paste the whole of [`final-exam.gs`](final-exam.gs). Save.
3. In the toolbar, choose the function **setup** and press **Run**. Allow access when Google asks (the script needs this spreadsheet, and to read the exam's answer file from the website). The Sheet now has the tabs **Settings**, **Roster** and **Attempts**.
4. In **Settings**, fill in at least **Teacher passphrase** (a long phrase students cannot guess). To try the demo, also see below.
5. **Deploy > New deployment.** Select type **Web app**. Execute as: **Me**. Who has access: **Anyone**. Deploy, and copy the **Web app URL** (it ends in `/exec`).
6. Paste that URL into [`config.js`](config.js), between the quotes after `api:`, and publish it (commit and push). GitHub Pages may take a few minutes to show the change.
7. Open the teacher page, type the passphrase, and check that the box says **Exam key OK**.

Updating the script later (for example after a change to `final-exam.gs`): paste the new code, save, then **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. The URL stays the same.

### Settings tab

| Setting | Meaning |
|---|---|
| PIN | The PIN students type. Set it with **New PIN** on the teacher page. Blank = closed: nobody can start or move computers; students already in the exam carry on. |
| Exam | Which exam: a folder name under `final/exams/` (the demo is `demo`). |
| Exam key | The key printed when the exam was built. Keep it private. |
| Minutes | Exam length. Blank = the length in the exam itself (30 in the demo). Changing it changes everyone's time. |
| Departures allowed | Leaving the page this many times submits automatically. Default 3. 0 = record only. |
| Versions | Which versions to hand out, e.g. `A,B`. Blank = all. |
| Teacher passphrase | Opens the teacher page. 10 wrong tries lock it for 10 minutes. |
| Site | Where the exam files are. Leave it. |

Changes reach the pages within about half a minute.

### Roster tab (optional)

Columns: **Class**, **Student no.**, **Name**, one student per row (paste from your class lists). When the roster has students, only they can start, with these names and classes. When it is empty, anyone with the PIN can start and types their own name.

### Attempts tab

One row per student: version, status, score, section scores, start and submit times, time used, computers used, events (started, paused, moved, resumed, submitted and why), question results (`1 ✓, 2 ✗, 6-7 1/2, ...`), departures and their log, and the answers. Some internal columns are hidden. **Do not sort, delete or move rows during an exam** (use a filter view or a copy of the tab). A reset keeps the old row, renamed `demo (reset ...)`.

## Trying the demo

The demo reuses the reading and listening quizzes of Weeks 12 to 14: each of the four versions has one reading quiz (questions 1 to 10) and one listening quiz (11 to 20), 30 minutes in all.

In **Settings**: Exam `demo`, Exam key

```
b832ff34f81f7d5612eacb08d96f86e2d5dd70102618c8fba664dbf3a3174b71
```

This key is public: the demo answers are already in the quiz pages. Never use it for a real exam (building a new exam makes a new key).

Then on the teacher page press **New PIN**, open the student page in another browser (or a private window), and try it, including Pause, moving to another browser and Resume.

## Putting in the real exam

The exam is written as one JSON file. [`tools/demo/exam.json`](tools/demo/exam.json) is a complete example; copy it and change it. Then build it:

```
node final/tools/build.mjs path/to/exam.json
```

This writes `final/exams/<exam>/` and prints a new **Exam key**. Put the exam name and the key in the Settings tab, and publish the new folder (commit and push). Keep `exam.json` and the key private (not in the repository); the published files are encrypted.

To rebuild after a correction, pass the same key so that the Settings stay valid:

```
node final/tools/build.mjs path/to/exam.json --key <the Exam key>
```

If the source is lost, it can be recovered from the published files with the key:

```
node final/tools/build.mjs --unpack final/exams/<exam> --key <the Exam key> --to <folder>
```

Do not rebuild an exam while students are taking it.

### The source format

```json
{
  "exam": "final-2026",
  "title": "Final Exam",
  "minutes": 60,
  "versions": {
    "A": { "sections": [ { "title": "Reading", "parts": [ ... ] }, { "title": "Listening", "parts": [ ... ] } ] },
    "B": { ... }, "C": { ... }, "D": { ... }
  }
}
```

- `exam`: the folder name, lower-case letters, digits and hyphens.
- `versions`: one entry per version, named with capital letters (A, B, C, D). Each version has its own `sections`.
- A **section** is a tab: `title`, optional `kind` (`reading` or `listening`; a title containing "listen" means listening), optional `intro` (HTML), and `parts`.
- A **part**: optional `label` (e.g. "Passage") and `title`; for reading, `text` (the passage, HTML); for listening, `audio` (`{ "src": "path/to/file.mp3", "label": "Recording 1" }`, path relative to the JSON file; mp3, m4a, aac, ogg, wav or webm). Then `groups`.
- A **group** of questions: optional `h` (heading, e.g. "Questions 1–6"), `ins` (instructions, HTML), `guide` (`TF`, `TFNG` or `YNG` for the usual explanation box, or your own HTML), `list` (for `sel` questions: `[["i", "First heading"], ["ii", "Second heading"]]`), `words` (a word box for `box` questions), and `qs`, the questions.
- Pictures: `<img src="picture.png">` in any text is put inside the encrypted paper.

Each **question** has `n` (its number; a range like `"6–7"` for a choose-two question), `t` (its type) and the answer:

| `t` | What the student does | Fields |
|---|---|---|
| `mcq` | chooses one option | `q`, `o` (2 to 10 options), `a` (letter, e.g. `"B"`) |
| `tf` | TRUE / FALSE | `q`, `a` (`"TRUE"` or `"FALSE"`) |
| `tfng` | TRUE / FALSE / NOT GIVEN | `q`, `a` |
| `yng` | YES / NO / NOT GIVEN | `q`, `a` |
| `multi` | chooses several letters | `q`, `o`, `a` (list of letters); with `pick: 2`, "choose TWO": one mark per correct letter; without `pick`, "choose all": all or nothing |
| `sel` | picks from a dropdown (headings, matching) | `q`, `a` (a key of the group's `list`, or of the question's own `list`) |
| `box` | picks a word from the word box | `pre`, `post` (text before and after the blank) or `q`, `a` (one of the `words`) |
| `gap` | types the answer | `pre`, `post` or `q`, `acc` (accepted answers), optional `lim` (word limit) |

Optional on any question: `marks` (default 1), `ex` (an explanation, kept only in the encrypted source).

Typed answers are compared without regard to capitals, accents, punctuation, extra spaces, curly or straight apostrophes, or a leading "the", "a" or "an". The word limit counts every word typed, as in the quizzes: "the stylists" is two words.

## How it works, and what it protects

- `index.html` and `exam.js`: the student page. `../teacher.html`: the teacher page. `config.js`: the server address. `final-exam.gs`: the server (Apps Script). `tools/build.mjs`: builds an exam. `exams/<name>/`: the built exams.
- The clock and the answers live on the server, which is what makes pausing and moving computers possible.
- The papers are encrypted (AES-256-GCM). The server gives a student the key to their own version only, after the PIN. Before the PIN, nobody can read the questions, even from the website's files.
- The correct answers never reach the students' computers: the server marks the exam. The answer file on the website holds only keyed hashes of the answers, useless without the Exam key.
- Copying, pasting, the right-click menu and printing are blocked (`../assets/no-copy.js`), as in the quizzes. A web page cannot stop photos of the screen.
- The recordings can be played as often as the student wants, as in the quizzes.
- Google limits how many requests one script handles at the same moment (about 30 for one account). Each page talks to the server every 15 seconds for well under a second, so a few classes at once are fine; if a request fails, the page tries again and keeps the answers on the computer meanwhile.

## Tests

The server runs on stand-ins for the Google services, so everything can be tested without a Google account:

```
node final/tools/test/api.mjs          # the server: marking, PIN, pause and move, time, reopen, reset, roster
node final/tools/test/e2e.mjs          # the pages in Chromium (needs Playwright): the whole flow above
```

The tests build the demo and a small exam with every question type into a temporary folder, with test keys.
