// The help pages (ui/HelpScreen.tsx). Written for the game master using the app, in the app's own words:
// labels in bold are exactly what the screen shows. When a label or behaviour changes, change it here too.

import type { ComponentChildren, FunctionComponent } from "preact";
import type { Screen } from "../ui/Nav";
import { startTour } from "../ui/Tour";

export interface HelpPage {
  id: string;
  title: string;
  group: string;
  lead?: string;
  /** Help opened from this tab starts on this page. */
  screens?: Screen[];
  Body: FunctionComponent;
}

/** A label as the screen shows it. */
const U = ({ children }: { children: ComponentChildren }) => <b class="ui">{children}</b>;
const K = ({ children }: { children: ComponentChildren }) => <kbd>{children}</kbd>;
/** A link to another help page. */
const Go = ({ to, children }: { to: string; children: ComponentChildren }) => (
  <button class="lnk" onClick={() => window.dispatchEvent(new CustomEvent("moodforge:help", { detail: to }))}>{children}</button>
);
const Tip = ({ warn, children }: { warn?: boolean; children: ComponentChildren }) => <div class={`help-tip ${warn ? "warn" : ""}`}>{children}</div>;

export const HELP_PAGES: HelpPage[] = [
  // ------------------------------------------------------------------ Start
  {
    id: "start",
    title: "Welcome",
    group: "Start",
    screens: ["help"],
    lead: "moodforge plays music, ambience and sound effects at your table, matched to where the story is. You prepare once, then play with a few taps or keys.",
    Body: () => (
      <>
        <h3>The five tabs</h3>
        <p>The tabs are at the top; on a tablet or phone they are in the menu <U>☰</U>. Your browser's or phone's Back closes an open sheet, then goes back to the tab before.</p>
        <table>
          <tbody>
            <tr><td><U>Play</U></td><td>The session: places, music, ambience, sound keys, Silence. <Go to="play">More</Go></td></tr>
            <tr><td><U>Adventure</U></td><td>Give moodforge your adventure text; it plans places with music, ambience and sounds, and prepares them. <Go to="adventure">More</Go></td></tr>
            <tr><td><U>Scenes</U></td><td>Change scenes, or build them by hand from your library and your own files. <Go to="scenes">More</Go></td></tr>
            <tr><td><U>Library</U></td><td>Every music file and sound you have: listen, label, add your own, delete. <Go to="library">More</Go></td></tr>
            <tr><td><U>Settings</U></td><td>The server connection, budget, defaults, crossfades, the test-tone demo. <Go to="settings">More</Go></td></tr>
          </tbody>
        </table>
        <p>On the right of the bar: the <U>?</U> for this help (or the <K>?</K> key), the dot that shows whether the server answers, and during a session the Silence button. <Go to="online">Online play</Go> adds a tower button.</p>

        <h3>Three ways to begin</h3>
        <ol>
          <li><b>Try it without anything:</b> <U>Settings</U> → <U>Build test-tone demo</U>, then <U>Play</U> → <U>Start session</U>. Three scenes of synthetic tones, no files, no costs.</li>
          <li><b>Plan an adventure:</b> drop the adventure's PDF on the <U>Adventure</U> tab and press <U>Read and plan</U>. Check the plan, generate what is missing, press <U>Open in Play ▸</U>. <Go to="adventure">Planning an adventure</Go></li>
          <li><b>Use your own music:</b> on <U>Scenes</U>, start a scene from a type (Tavern, Cave, Forest…) and drop your music files onto <U>Normal</U>, <U>Fight</U> or <U>Success</U>. <Go to="scenes">Building scenes</Go></li>
        </ol>

        <h3>What needs the server</h3>
        <p>Planning, generating, the shared library, keeping your devices in step and online play run on the library server. Playing does not: everything a session needs is stored in this browser first, so the table keeps sounding when the network drops. <Go to="devices">Devices and offline</Go></p>

        <Tip>New here? <button class="lnk" onClick={startTour}>Take the tour</button>: two minutes through the tabs.</Tip>
      </>
    ),
  },

  // ------------------------------------------------------------------ Prepare
  {
    id: "adventure",
    title: "Planning an adventure",
    group: "Prepare",
    screens: ["prep"],
    lead: "The Adventure tab reads your adventure and plans its places: music for normal play, fights and successes, ambience, and sounds. Then it prepares them for play.",
    Body: () => (
      <>
        <p>The bar at the top shows three steps: <U>Adventure</U>, <U>Plan</U> and <U>Ready to play</U>. The first two are buttons; <U>Ready to play</U> lights up by itself once every needed sound is stored in this browser.</p>

        <h3>Give the adventure</h3>
        <ul>
          <li>Drop a PDF, Markdown or text file on <U>Drop the adventure here, or click to choose</U>, or paste the text and press <U>Use pasted text</U> (at least 200 characters). This only stores the text on your server; nothing is sent to the planner yet.</li>
          <li><b>The setting</b> beside it applies to this adventure: <U>Campaign or world</U>, <U>How it should sound</U> (style, instruments, what to avoid), <U>Vocals</U>, <U>Reuse matching sounds from the library first</U>, and <U>Only what the text describes (no guesses)</U>. Fields save when you leave them. Defaults for new adventures are in <Go to="settings">Settings</Go>.</li>
          <li>Press <U>Read and plan</U>. One request goes to the planner (Claude); it takes a few minutes, more for a long book, and shows its progress. What it will probably cost stands beside the button, the true cost afterwards in the <U>Planner</U> line. There is no confirmation, so check the setting first. <U>Stop</U> ends it; what was read and written until then is charged. A second request follows only when the first answer cannot be read.</li>
          <li><U>Open an adventure</U> switches between adventures you planned; <U>Use another text</U> starts a new one (the old one stays in the list). The pencil next to the name renames it.</li>
        </ul>

        <h3>Check the plan</h3>
        <p>Three columns: the <b>places</b> on the left, the <b>plan</b> of the selected place in the middle, <b>your text</b> on the right with every quoted passage marked in the colour of its layer.</p>
        <ul>
          <li>Each place has a <U>Mood</U>, a time, and whether a fight is planned. <U>Ways</U> lists where the story can go next.</li>
          <li>Each line (a music piece, an ambience part, a sound) shows a status on the right. <b>Click the status</b> to switch between <U>To generate</U> (made before play, costs credits) and <U>On demand</U> (kept as a description only, costs nothing). <U>From library</U> means an existing file is reused.</li>
          <li><b>Click a line</b> to open it: change its English <U>Description for generation</U> (saved when you leave the field), its mood or kind, listen, make <U>Other take</U>, <U>Generate this now</U>, or <U>Remove</U> it (<U>Undo</U> stands at the foot of the screen for a few seconds). A line marked <U>described differently now: listen</U> kept its files although the last plan describes it in other words: listen, then press <U>The files fit</U> or make another take.</li>
          <li>Click a marked passage in the text to jump to its line.</li>
          <li><U>Whole adventure</U> at the end of the place list holds fallback fight and success music, used wherever a place has none of its own.</li>
          <li><U>Not turned into places</U> lists parts of the text the planner did not make places of.</li>
          <li><U>Plan again</U> keeps your edits, statuses and everything already generated. The plan then says what changed; <U>Undo: back to the previous plan</U> there or on step 1 brings the plan before back, with everything made since.</li>
          <li>Removing a scene in the <Go to="scenes">Scenes</Go> tab takes its place out of the plan, on every device and also when you plan again. It is listed under <U>Taken out</U> below the places; <U>Put back</U> returns it.</li>
          <li>With <U>Only what the text describes</U>, a line whose passage is not in the text word for word stays <U>On demand</U> until you decide; the <U>Check</U> line on step 1 names them.</li>
        </ul>

        <h3>Prepare and play</h3>
        <p>The button at the top right does the next thing needed:</p>
        <ul>
          <li><U>Generate N missing</U> asks first, with a credit estimate and what it leaves of this month's budget, then generates everything marked <U>To generate</U> and copies it into this browser. <U>Stop</U> cancels takes that have not started.</li>
          <li><U>Store N in this browser</U> copies files that are generated but not yet in this browser (free).</li>
          <li><U>Open in Play ▸</U> appears when everything is stored. It brings the plan's new places into your scenes and keeps the changes you made.</li>
        </ul>
        <p><U>Prepare only this place</U> (top of a place) does the same for one place: the cheap way to try generation. <U>Play what is ready ▸</U> opens Play with the places that are complete.</p>
        <Tip><U>Generate this now</U> on a single line only generates it; it is stored in this browser with the next <U>Store N in this browser</U>.</Tip>
        <p>More on costs: <Go to="costs">Generating and credits</Go>.</p>
      </>
    ),
  },
  {
    id: "scenes",
    title: "Building scenes",
    group: "Prepare",
    screens: ["setup"],
    lead: "A scene is one place at the table: music for Normal, Fight and Success, one or more ambience backgrounds made of parts, and up to eight sound keys. The Scenes tab changes them, or builds them by hand.",
    Body: () => (
      <>
        <h3>The scene list</h3>
        <ul>
          <li>The left column holds the <U>Adventure</U> name and the scenes in order. Drag the <U>⠿</U> grip to reorder (or focus it and use the arrow keys).</li>
          <li><U>+ New scene</U> starts from a <U>Type</U> (Tavern, Cave, Harbour, Camp at night, Forest, Dungeon: named parts and sound slots, all still empty), a <U>Copy</U> of another scene (same files, own changes), or <U>Empty</U>.</li>
          <li>Under the list: the scene's <U>Name</U>, <U>Short line</U> and <U>Mood when the scene opens</U>, and <U>Remove scene</U>.</li>
          <li><U>Open other scenes</U> switches to another set you built by hand. Planned adventures open from the <Go to="adventure">Adventure</Go> tab.</li>
        </ul>

        <h3>Music</h3>
        <ul>
          <li><U>Normal</U> plays most of the time; <U>Fight</U> and <U>Success</U> when you switch state in play. Without music of their own, the normal music keeps playing.</li>
          <li>With several tracks, choose <U>shuffle</U> or <U>in order</U>. Dragging a track switches the list to in order.</li>
          <li>Click a track for its details: rename it, <U>Change labels</U> (mood, voices: these change the file everywhere), listen, or <U>Remove from this scene</U> (the file stays stored).</li>
          <li>A fight opener (a short crescendo played once when a fight starts) only comes from generation.</li>
        </ul>

        <h3>Ambience</h3>
        <ul>
          <li>A <b>background</b> is made of <b>parts</b> you can switch on and off in play. The first background plays when the scene opens; add others with <U>+ Add another background (a second room, night, rain)</U>.</li>
          <li><U>+ Add a part</U>: <U>Continuous</U> parts loop (wind, crowd); <U>Now and then</U> parts play single sounds at random intervals (a dog barks, a door creaks).</li>
          <li>Click a part to change its name, kind, interval, whether it is on at scene start, and its takes. Several takes alternate.</li>
        </ul>

        <h3>Sounds · keys 1–8</h3>
        <p>Eight tiles, one per key. Click one to give it a sound, a <U>Label</U> and an <U>Icon</U>, or <U>Empty this slot</U>.</p>

        <h3>Adding music and sounds</h3>
        <p>Every <U>+ Add</U> opens a panel on the right with three ways, cheapest first:</p>
        <ol>
          <li><b>Your library:</b> the closest matches to the scene first, ▶ to listen, <U>Add</U>.</li>
          <li><b>Your own files:</b> <U>+ Own files</U>, or drop files straight onto <U>Normal</U>, <U>Fight</U>, <U>Success</U> or the open panel. <Go to="own-files">Your own files</Go></li>
          <li><b>✦ Generate:</b> describe what you need, <U>Check library and cost</U>, then <U>Get it (N new)</U>. Only this last step costs credits. <Go to="costs">Credits</Go></li>
        </ol>
        <Tip>Removing a scene, a background, a track, a part, a take or a sound does not ask first: for a few seconds a message at the foot of the screen offers <U>Undo</U> (also <K>Ctrl</K> <K>Z</K>). Files stay in the library.</Tip>
        <p>Changes are kept in step with your other devices. <Go to="devices">Devices</Go></p>
      </>
    ),
  },
  {
    id: "library",
    title: "The library",
    group: "Prepare",
    screens: ["library"],
    lead: "Everything you have, in one list: files in this browser and in the server library, matched by content, so the same file is one row.",
    Body: () => (
      <>
        <h3>Finding</h3>
        <ul>
          <li><U>Search names, prompts, tags</U>: every word you type must appear.</li>
          <li><b>Kind:</b> <U>Music</U> is chosen at first; pick <U>Ambience</U>, <U>Sounds</U> or <U>Everything</U> to see the rest.</li>
          <li>Narrow by <U>Mood</U>, <U>Made for</U> (normal, fight, success), <U>Where</U> (in this browser, only in the server library, deleted) and <U>In scenes</U>. <U>Clear filters</U> resets them (not Kind). <U>Sort</U> orders the list.</li>
        </ul>

        <h3>Each file</h3>
        <ul>
          <li><U>▶</U> listens (again to stop). The pencil renames it here and in the server library.</li>
          <li><U>Labels</U>: <U>What is it?</U> (music, stinger, ambience background, ambience spot, sound), mood and voices for music, category for sounds, <U>Loops seamlessly</U> for backgrounds. Labels decide where a file is offered; they do not change the sound.</li>
          <li><U>Add to scene</U> puts it into a scene; music for a chosen state, sounds onto the first free key.</li>
          <li>The cloud icon uploads a file that is only in this browser; the link in the header uploads all of them.</li>
          <li>The bin deletes. With a copy in the server library it can be brought back: <U>Where</U> → <U>deleted (can be restored)</U> → <U>Restore</U>. A file only in this browser is gone for good.</li>
          <li>The screen icon removes a file <b>from this browser only</b>, to free space: the server library keeps it, and it is fetched again when it is needed. It shows for files that the open scenes do not use.</li>
        </ul>

        <h3>Adding files</h3>
        <p><U>Own files</U> opens the panel: choose what the files are (and mood for music), then <U>Choose files…</U>, or drop files and folders anywhere on the page. <Go to="own-files">Your own files</Go></p>
      </>
    ),
  },
  {
    id: "own-files",
    title: "Your own files",
    group: "Prepare",
    lead: "Music and sounds from your computer go into this browser at once and into the server library in the background, so your other devices have them too.",
    Body: () => (
      <>
        <h3>Where to drop</h3>
        <ul>
          <li><b>Scenes tab:</b> onto <U>Normal</U>, <U>Fight</U> or <U>Success</U>, or onto any open add panel (ambience part, takes, a sound key). While you drag, the places that take files are outlined.</li>
          <li><b>Library tab:</b> anywhere on the page. The bar at the bottom says what the files become; change that in the <U>Own files</U> panel first.</li>
          <li>Whole folders work, subfolders too; other files in them are skipped. MP3, WAV, OGG, FLAC and M4A play everywhere.</li>
          <li>40 files or more ask before they start.</li>
        </ul>

        <h3>Nothing is stored twice</h3>
        <ul>
          <li>The same content as a file you have, whatever its name: nothing is stored again; the copy you have is used, with its name and labels.</li>
          <li>The same name and length but other content (another format, changed tags): you are asked. <U>Use what I have</U> or <U>Add as new</U>.</li>
          <li>A file already in the list you dropped it on is not added a second time.</li>
        </ul>

        <h3>Moods</h3>
        <p>In play, music is picked by mood, and your own music arrives without one. Give it moods under <U>Labels</U> in the Library, in a track's details on Scenes, or by dragging it across the mood line in the playlist during play. With the planner on the server, <U>Settings</U> → <U>Tag music without a mood</U> lets Claude do it from each track's description.</p>
        <Tip>A stinger (a short success cue) is uploaded as music first; then change <U>What is it?</U> to <U>Stinger</U> under <U>Labels</U>.</Tip>
      </>
    ),
  },
  {
    id: "costs",
    title: "Generating and credits",
    group: "Prepare",
    lead: "Two services cost money: Claude for planning (billed in dollars) and ElevenLabs for generating music and sounds (billed in credits). Everything else is free.",
    Body: () => (
      <>
        <table>
          <thead><tr><th>Action</th><th>Cost</th></tr></thead>
          <tbody>
            <tr><td><U>Read and plan</U>, <U>Plan again</U></td><td>One Claude request (a second one when the answer cannot be read); the probable cost stands beside the button, the true one afterwards in the <U>Planner</U> line. No confirmation.</td></tr>
            <tr><td>✦ <U>Write with AI</U>, <U>Tag music without a mood</U></td><td>Small Claude requests.</td></tr>
            <tr><td><U>Generate N missing</U>, <U>Prepare only this place</U></td><td>ElevenLabs credits; asks first with an estimate and what is left this month.</td></tr>
            <tr><td><U>Generate this now</U>, <U>Other take</U>, <U>Get it (N new)</U></td><td>Credits for that one line.</td></tr>
            <tr><td>In play: <U>+</U> new take, <U>⌕ Find or generate</U></td><td>Credits; asks first.</td></tr>
            <tr><td>Library sounds, your own files, <U>On demand</U> lines, playing</td><td>Free.</td></tr>
          </tbody>
        </table>
        <h3>Spending less</h3>
        <ul>
          <li>Keep <U>Reuse matching sounds from the library first</U> on: what the library has is used instead of generated.</li>
          <li>Switch lines you may not need to <U>On demand</U>; generate them later only if the table goes there.</li>
          <li>Try one place first with <U>Prepare only this place</U>.</li>
          <li>Music is billed by the minute: shorter takes under <U>Settings</U> → <U>Music length</U> cost less, but repeat sooner.</li>
        </ul>
        <h3>Limits</h3>
        <p><U>Settings</U> → <U>Budget</U> shows what this month used and sets a monthly cap; a request that would go over it is refused. The server can set a ceiling the app cannot raise. Credit figures are estimates: music cost is not reported back exactly.</p>
      </>
    ),
  },

  // ------------------------------------------------------------------ Play
  {
    id: "play",
    title: "Playing a session",
    group: "Play",
    screens: ["live"],
    lead: "Everything on the Play tab works from this browser's storage, so it keeps playing without network.",
    Body: () => (
      <>
        <h3>Start</h3>
        <p>Browsers play sound only after a click: press <U>Start session</U> (or <K>Space</K>). Music and ambience of the scene fade in. The screen stays on while a session runs, on every tab. Reloading or closing the page stops the sound, so the browser asks first.</p>

        <h3>Places</h3>
        <ul>
          <li>The bar at the bottom holds the places in order. <U>◀</U> <U>▶</U> step through them, <K>Space</K> goes to the next. <U>Way from here</U> and → mark where the story can go; <U>☰ All places</U> lists them all.</li>
          <li>A new place starts in Normal with its own mood: the music fades over, the ambience crossfades to its first background.</li>
        </ul>

        <h3>Normal, Fight, Success</h3>
        <ul>
          <li><U>Fight</U> (<K>F</K>) crossfades to fight music, with a short opener first when the scene has one.</li>
          <li><U>Success</U> (<K>S</K>) plays a success cue to its end and returns to Normal (without a success cue in the scene, after 12 seconds); <U>Hold</U> stays in Success.</li>
          <li><U>Normal</U> (<K>N</K>) goes back.</li>
        </ul>

        <h3>Mood</h3>
        <p>The mood row shows the moods this scene's music has. Picking one plays music of that mood next; a track that fits plays on. <U>More ▾</U> holds the rest. With no music of that mood, a note offers <U>Add … music</U> from your library or <U>Generate a new … piece</U>.</p>

        <h3>The music row</h3>
        <ul>
          <li><b>Click the title</b> to open the playlist: play a track now, reorder, drag tracks across the mood line to give or take a mood, bring back set-aside tracks.</li>
          <li>The progress bar jumps where you click.</li>
          <li><U>Skip</U> (<K>K</K>) fades the music out; the ambience carries the gap.</li>
          <li><U>+</U> generates a new take of the current mood (asks first, costs credits).</li>
          <li>👍 plays such tracks a little more often this session. 👎 sets the track aside in this scene and skips it; press it again, or <U>Bring back</U> in the playlist, to undo.</li>
        </ul>

        <h3>Ambience</h3>
        <ul>
          <li>Switch parts on and off, set their level. The button with the background's name switches the whole background, also to one of another place.</li>
          <li>Your switches and levels last for this session, also after a reload. A new session (12 hours without sound, or <U>New session</U> on the start screen) begins with the scene's values; <U>Reset</U> brings them back at once. A value you edit on <U>Scenes</U> counts from then on.</li>
          <li><b>“file missing”</b> next to a part: none of its files can be played in this browser. It starts by itself once one arrives.</li>
          <li><U>Add a part, e.g. rain (A)</U> finds parts in your library, or generates one after asking. An added part stays in the scene.</li>
        </ul>

        <h3>Balance and volume</h3>
        <p>Drag the point in the <U>Triangle</U> between music, ambience and sounds, or click its small dots (music, ambience, sounds, equal). <U>Slider</U> gives three faders instead. <U>Main</U> is the overall volume.</p>

        <h3>Sounds</h3>
        <ul>
          <li>Press a pad or its key <K>1</K>–<K>8</K>. Sounds beyond eight play by click.</li>
          <li>The pencil edits the list: reorder, replace, remove. <U>Find a sound</U> adds one (it plays once at the table as you pick it).</li>
        </ul>

        <h3>Silence</h3>
        <p>The Silence button in the top bar, or <K>Esc</K>: the first press fades everything out, a second press (<U>Stop now</U>) stops at once. <U>Resume</U> brings the sound back. It works from every tab while a session runs, and the button stays where it is while a sheet or a question is open.</p>
        <p>After a stop nothing sounds until <U>Resume</U>, not even a single sound: you can choose the next place, state or mood in quiet, and Resume starts with it.</p>
        <Tip>On a phone or tablet the screen has three pages, <U>Ambience</U>, <U>Balance</U> and <U>Sounds</U>: swipe or tap the tabs; held sideways, they stand beside what plays. If the phone locks or a call comes in, <U>Sound paused by the device</U> appears: tap <U>Continue</U>.</Tip>
        <p>All keys: <Go to="keys">Keyboard</Go>.</p>
      </>
    ),
  },
  {
    id: "keys",
    title: "Keyboard",
    group: "Play",
    lead: "At the table the keyboard is quickest. These keys work on the Play tab.",
    Body: () => (
      <>
        <table>
          <thead><tr><th>Key</th><th>What it does</th></tr></thead>
          <tbody>
            <tr><td><K>Space</K></td><td>Start the session; then: next place in the list</td></tr>
            <tr><td><K>1</K> – <K>8</K></td><td>Play the sound on that key</td></tr>
            <tr><td><K>N</K> <K>F</K> <K>S</K></td><td>Normal, Fight, Success</td></tr>
            <tr><td><K>K</K></td><td>Skip the track</td></tr>
            <tr><td><K>A</K></td><td>Add an ambience part (opens the search)</td></tr>
            <tr><td><K>Esc</K></td><td>Silence: fade out; press again to stop. Also on other tabs while a session runs.</td></tr>
            <tr><td><K>?</K></td><td>This help, from any tab</td></tr>
            <tr><td><K>←</K> <K>→</K></td><td>On the focused progress bar: jump 10 s. On the focused triangle: move the balance (also <K>↑</K> <K>↓</K>).</td></tr>
          </tbody>
        </table>
        <h3>When keys do nothing</h3>
        <ul>
          <li>While you type in a field: <K>Esc</K> leaves the field first.</li>
          <li>While a sheet, menu or dialog is open: <K>Esc</K> closes it instead of silencing; press it again for Silence, or use the Silence button, which stays in reach. <K>Tab</K> stays inside the sheet.</li>
          <li>With <K>Ctrl</K>, <K>Alt</K> or <K>Cmd</K> held, and while a key is held down (it counts once).</li>
          <li>The arrow keys move the balance only while the triangle has the focus (after a click on it, or with <K>Tab</K>); all other keys keep working.</li>
        </ul>
      </>
    ),
  },
  {
    id: "online",
    title: "Online play",
    group: "Play",
    lead: "Players at an online table hear the session in their browser while everyone talks on Discord (or any voice chat). The music arrives about as fast as the voices.",
    Body: () => (
      <>
        <h3>For you</h3>
        <ol>
          <li>On the Play tab, press the tower button in the top bar, then <U>Go online</U>.</li>
          <li><U>Copy</U> the link and post it in your Discord channel. It stays the same from session to session, so you can pin it.</li>
          <li>Press <U>Start session</U>. The tower shows how many are listening; the sheet names them.</li>
        </ol>
        <ul>
          <li>Players hear the mix after <U>Silence</U> and before <U>Main</U>: <U>Main</U> is only your own volume, Silence reaches them too, and <U>Players' volume</U> in the sheet sets how loud the stream is.</li>
          <li>The stream runs on while you look at another tab.</li>
          <li><U>Go offline</U> ends it. <U>New link…</U> makes a new link and shuts out the old one.</li>
          <li>Going online on a second device takes the stream over only when you press <U>Send from here</U>; the first device then says so.</li>
          <li>If the connection breaks for longer, a note says that players hear nothing. It reconnects by itself (not when another device sends by then); <U>Send again</U> tries at once.</li>
        </ul>

        <h3>For your players</h3>
        <ul>
          <li>Open the link in Chrome, Edge or Firefox on a computer, enter a name if you like, press <U>Listen</U>.</li>
          <li>The page can be opened before the session: it waits and connects by itself, also after a break.</li>
          <li>Set the music's volume on the page, the voices in Discord.</li>
        </ul>
        <Tip warn><b>Everyone wears headphones</b>, you too. From speakers the music reaches the microphone, and Discord sends it to everyone again, a little late.</Tip>

        <h3>If someone hears nothing</h3>
        <ul>
          <li><b>“Waiting for the GM to go online”:</b> you are offline, or they have an old link. After two minutes the page says so too.</li>
          <li><b>“Connected. Waiting for the GM's sound…”:</b> press <U>Start session</U>, or <U>Send from here</U> if the sheet says another device is sending.</li>
          <li><b>“Listening” but silent:</b> check <U>Players' volume</U>, Silence, and their volume slider and system volume.</li>
          <li><b>“The browser holds the sound back”:</b> they press <U>Turn the sound on</U>.</li>
          <li><b>“Listening” with the bar moving but nothing heard:</b> their browser tab or system output is muted.</li>
          <li><b>Never connects:</b> some company networks block the audio ports. Try another network.</li>
        </ul>
      </>
    ),
  },

  // ------------------------------------------------------------------ Setup
  {
    id: "settings",
    title: "Settings and the server",
    group: "Setup",
    screens: ["settings"],
    lead: "Settings connects this browser to the library server and holds what applies to all adventures.",
    Body: () => (
      <>
        <h3>Library server</h3>
        <ul>
          <li><U>Address</U>: leave it empty when the server also serves this app. <U>Token</U>: the server's <code>MOODFORGE_TOKEN</code>, stored in this browser only. <U>Save and check</U> tests both.</li>
          <li>The dot in the top bar shows whether the server answers; click it to come here.</li>
          <li><U>On the server</U> shows which services are set up: sound generation (ElevenLabs), the adventure planner (Claude), where files are stored, when the library index was last backed up, and why generation waits if it does.</li>
        </ul>
        <h3>What applies to everything</h3>
        <ul>
          <li><U>Mood tags</U>: <U>Tag music without a mood</U> lets Claude give each untagged track a mood.</li>
          <li><U>Budget</U>: credits used this month, and the <U>Monthly cap</U>. <Go to="costs">Credits</Go></li>
          <li><U>Music length</U>: how long one generated take is, per state.</li>
          <li><U>New adventures start with</U>: the setting new adventures get.</li>
          <li><U>Crossfades</U>: how long music overlaps from track to track, and on a state change. Stored in this browser.</li>
        </ul>
        <h3>Adventures on the server</h3>
        <ul>
          <li><U>Earlier versions</U>: the last 20 versions of an adventure's scenes. <U>Go back to this</U> brings one back on every device; the scenes as they are now stay in the list.</li>
          <li><U>Delete…</U>: removes the adventure with its text, plan and scenes from the server. Its sounds stay in the library; backups of the server hold the text until they expire.</li>
        </ul>
        <h3>This browser</h3>
        <ul>
          <li><U>Stored here</U> and <U>Kept safe</U>: how much this browser holds, and whether it may delete files when the disk runs low. Installing the app or bookmarking it usually keeps them safe.</li>
          <li><U>Free … MB</U>: removes the files the open scenes do not use from this browser. The server library keeps them; files it has no copy of stay.</li>
          <li><U>Build test-tone demo</U>: three scenes of synthetic tones to try Play. It replaces the open scenes (it asks first when that loses anything) and stays in this browser.</li>
          <li><U>Delete everything in this browser</U>: scenes and sound files stored here. The server library is not touched.</li>
        </ul>
        <p>Some cards only show while the server answers.</p>
      </>
    ),
  },
  {
    id: "devices",
    title: "Devices and offline",
    group: "Setup",
    lead: "Use moodforge on a laptop at the table and on your phone: scenes stay in step, and play never waits for the network.",
    Body: () => (
      <>
        <h3>In step across devices</h3>
        <ul>
          <li>The scenes of an adventure, and scenes built by hand, are kept on the server. A change on one device reaches the others within a minute, or when the app comes to the front.</li>
          <li>Changes on both sides are merged: nothing added on either side is lost.</li>
          <li>Sound files a device does not have yet are fetched in the background, or when they are first played.</li>
          <li>A sound that cannot be sent (too large, for example) holds up nothing else: a note names it, with <U>Try again</U> and <U>Take it out of the scenes</U>. Until then only this device plays it.</li>
          <li>While the server cannot be reached, changes wait and are sent when it is back; the top bar says so.</li>
          <li>The test-tone demo stays in its browser.</li>
        </ul>
        <h3>Without network</h3>
        <ul>
          <li>The app itself starts without network once it has been opened, also when the server is down or the network does not answer, and plays everything stored in this browser.</li>
          <li>Above <U>Start session</U> it says how many of the sounds are in this browser, and fetches the others.</li>
          <li>Planning, generating, new takes and online play need the server.</li>
          <li>Before a session at a table without network, open the adventure's <U>Plan</U> step: <U>Ready to play</U> lit means every needed sound is stored.</li>
        </ul>
        <h3>New versions</h3>
        <p>When a new version is ready while the app is open, a note offers <U>Reload</U>. Nothing reloads by itself: during a session a reload stops the sound until you start again.</p>
      </>
    ),
  },
  {
    id: "trouble",
    title: "When something is wrong",
    group: "Setup",
    Body: () => (
      <>
        <h3>No sound at all</h3>
        <ul>
          <li>Press <U>Start session</U>: browsers play nothing before a click.</li>
          <li>Silence may be on: the top bar shows <U>Resume</U>.</li>
          <li>Check <U>Main</U>, the balance triangle, and the device's volume and output (a Bluetooth speaker may have dropped).</li>
          <li><U>Sound paused by the device</U>: tap <U>Continue</U>.</li>
        </ul>
        <h3>A place has no music</h3>
        <ul>
          <li>“Cannot play …”: that track's file is missing or damaged; the next one plays. Import it again, or remove it from the scene.</li>
          <li>“No music in this slot”: the scene has no music for this state; add some on <U>Scenes</U>.</li>
          <li>A mood without music: the other music plays, and a note offers to add some.</li>
          <li>Files still arriving from the server start by themselves when they are there.</li>
        </ul>
        <h3>The server</h3>
        <ul>
          <li><U>Server offline</U> in the top bar: playing goes on; check the address and token in <Go to="settings">Settings</Go>.</li>
          <li>“The server refuses this token”: enter the right token in Settings.</li>
          <li><U>Sign-in expired</U>: reload the page and sign in again. Changes wait in this browser meanwhile.</li>
          <li>“The order may have arrived all the same”: the connection broke after you asked for a new sound. Try again when it is back; the same order is not made twice.</li>
          <li>Generation buttons missing or off: the server has no ElevenLabs key; planning off: no Anthropic key. <U>On the server</U> in Settings shows which.</li>
          <li>Generation waits: the server cannot store new sounds at the moment. It goes on by itself; finished takes are kept. <U>On the server</U> in Settings says what is wrong.</li>
          <li>A request refused for the budget: raise or wait for the <U>Monthly cap</U>.</li>
        </ul>
        <h3>The app does not open</h3>
        <ul>
          <li>“Could not open its stored data”: reload, and close other tabs with moodforge. In a private window storage may be off.</li>
        </ul>
        <h3>Files</h3>
        <ul>
          <li>“Not audio this browser can play”: use MP3, WAV, OGG, FLAC or M4A.</li>
          <li>“No room for more sound files”: free disk space, or use <U>Free … MB</U> under <U>Settings</U> → <U>This browser</U>.</li>
          <li>A deleted file with a copy on the server: <U>Library</U> → <U>Where</U> → <U>deleted (can be restored)</U>.</li>
        </ul>
        <p>Online play has its own list: <Go to="online">Online play</Go>.</p>
      </>
    ),
  },
];

export const helpPage = (id: string) => HELP_PAGES.find((p) => p.id === id) ?? HELP_PAGES[0];

/** The page Help opens on from a tab. */
export const pageFor = (s: Screen) => HELP_PAGES.find((p) => p.screens?.includes(s))?.id ?? "start";
