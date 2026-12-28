// The faces the app loads from packages. Every family a theme names (the monos, Brygada 1918, Besley,
// Shantell Sans, Share Tech Mono, Playpen Sans), Monaspace Krypton and Radon included, is vendored in
// app/src/assets/fonts/ and declared by @font-face in global.css, as Libron is. Monaspace Xenon, Neon and
// Argon are selectable monos (see settings.ts FONT_STACKS).
import '@fontsource/monaspace-xenon/400.css'
import '@fontsource/monaspace-xenon/500.css'
import '@fontsource/monaspace-xenon/700.css'
import '@fontsource/monaspace-neon/400.css'
import '@fontsource/monaspace-neon/500.css'
import '@fontsource/monaspace-neon/700.css'
import '@fontsource/monaspace-argon/400.css'
import '@fontsource/monaspace-argon/500.css'
import '@fontsource/monaspace-argon/700.css'
// The proportional faces, for note prose and chat message bodies only. IBM Plex Serif (static cuts: 400
// body, 500 h4-h6, 600 h1-h3, 700 strong, plus their italics) and Lora are selectable. Lora's package
// declares `font-family: 'Lora Variable'` (not bare `'Lora'`): see the --prose-font comment in
// global.css's tokens section for why that string is load-bearing.
import '@fontsource/ibm-plex-serif/400.css'
import '@fontsource/ibm-plex-serif/400-italic.css'
import '@fontsource/ibm-plex-serif/500.css'
import '@fontsource/ibm-plex-serif/500-italic.css'
import '@fontsource/ibm-plex-serif/600.css'
import '@fontsource/ibm-plex-serif/600-italic.css'
import '@fontsource/ibm-plex-serif/700.css'
import '@fontsource/ibm-plex-serif/700-italic.css'
import '@fontsource-variable/lora/wght.css'
import '@fontsource-variable/lora/wght-italic.css'
