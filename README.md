# Pomodoro Tracker for Standard Notes

A pomodoro timer and per-note time tracker that lives in a strip under the Standard Notes editor. By **LiroLabs**.

- Timer always visible under the editor, showing the note you are working on (even while another note is open)
- **Work on this note** assigns the open note; switch notes mid-sprint and the time is split between them
- Recent notes list to switch task without opening the note
- Configurable work sprint, short break, long break and *long break after N sprints*, or turn pomodoros off for open-ended tracking
- Three distinct sounds: sprint end, break end, and a recurring alert every X minutes during a sprint
- Pause, skip and stop; breaks start automatically, the next sprint waits for you
- CSV export by date range: `Día;Sesión;Note;Start;End;Time Tracked` (Excel-friendly: `;` separator, UTF-8 with BOM)
- Follows your Standard Notes theme; data is stored encrypted in your Standard Notes account and syncs across devices

## Install

1. Publish this repository with GitHub Pages (Settings → Pages → *Deploy from a branch* → `main` / root).
2. Check that `https://lirolabs.github.io/sn-pomodoro/ext.json` opens. If your repository has another name, update `url` and `latest_url` in `ext.json`.
3. In Standard Notes: **Preferences → Plugins → Install Custom Plugin**, paste the `ext.json` URL, then **Install**.
4. Make sure the plugin is enabled. It appears under the editor of every note.
5. The first time, Standard Notes asks for permission to read the current note: accept (the plugin only reads the title).

## Use

| Action | How |
| --- | --- |
| Choose the task | Open a note → **Work on this note** |
| Switch task mid-sprint | Open the other note → **Switch to this note**, or click the task name and pick a recent note |
| Start / pause / resume | Round play/pause button |
| Skip | During a sprint: end it now and take the break. During a break: start the next sprint |
| Stop | Back to idle; the sprint time so far is saved |
| Settings | Gear icon |
| Export | Download icon → choose dates → **Download CSV** → drag the file into a note to attach it |

A sprint cannot start without a note. Duration changes apply from the next sprint or break. Alerts only play during sprints, and an alert that falls on the sprint end is replaced by the sprint-end sound.

**CSV columns:** `Día` (DD/MM/YYYY), `Sesión` (sprint number of the day; two rows share it when you switched note inside a sprint), `Note`, `Start`/`End` (HH:MM), `Time Tracked` (HH:MM:SS, pauses excluded). Breaks are not exported. A sprint in progress is added when it ends.

## Limits of the Standard Notes plugin API

Current Standard Notes versions don't let third-party plugins list all notes, create notes or attach files. This is why the plugin can only see the note you have open, and why the export is a download instead of an attachment. The download can fail on mobile; use *Show the CSV text* there.

Browsers may block sound until you click inside the plugin. A muted-speaker icon appears when that happens: click it. In the desktop app sound works without that step.

## Development

```
npm test                     # core logic tests (node >= 18)
python3 -m http.server 8765  # then open http://localhost:8765/dev/host.html
```

`dev/host.html` simulates Standard Notes: note switching (with the same iframe reload), themes, stored data and resizing. `js/core.js` holds all the timer and CSV logic as pure functions; `js/bridge.js` implements the Standard Notes component protocol; `js/sounds.js` synthesizes the sounds with Web Audio.

Debug in the dev console of the plugin frame: `__pomo.state`, `__pomo.scheduled`, `__pomo.played`.

## License

MIT
