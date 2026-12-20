# Copperline — twelve connections in six waves
Serve this directory over HTTP. Rebuild with npm ci then ./node_modules/.bin/esbuild source.js --bundle --minify --format=esm --outfile=play.js

This is a staged 44-second 3D replay of actual output geometry, not live solver timing. Gold front, amber rear (shown through the board). Starting with a deliberately opened demo board, native KiCad refill confirmed 20→18→16→14→12→10→8. Only selected paths from the incomplete solver result (exit 5) are used. Not fabrication-ready: 15 errors inherited from stock; no new marker identities in the seven states.

- Mitayi Pico by CIRCUITSTATE Electronics LLP, MIT (see MIT-License.txt); https://github.com/kkiissuu/Mitayi-Pico-RP2040/tree/63bb09da57b46cec30a6ab51447489bdab12527c . CIRCUITSTATE footprints under CC BY 4.0, https://creativecommons.org/licenses/by/4.0/
- Copperline, https://github.com/iamdarshg/Copperline/tree/d8762882229246e41b6aa4ab9c8b0a6d203462c7 (Copperline-MIT.txt); seed 72, 2 threads. Animated groups GPIO6/7, 24/4, 1/21, 16/20, 10/28, 27/26.
- Three.js (Three-LICENSE.txt). Assembly exported with KiCad at origin 136.7×63.6 mm. KiCad library contributors, https://gitlab.com/kicad/libraries/kicad-packages3D (CC BY-SA 4.0 with electronic design exception, see KiCad-LICENSE.md and models.sha256). Materials relit for display. U3 uses matching 7×7 mm 56-pin, 0.4 mm pitch, 3.2 mm exposed pad instead of the 5.6 mm model reference; CAD pads unchanged. The 39 placements are partial: USB alternatives, switches and unavailable flash package not substituted.

## Surface finish review

The render uses board-space procedural variation in the solder mask, metal and component finishes, a low-intensity studio reflection environment, and a transparent contact-shadow plane. High-frequency detail fades before pixel-scale aliasing. No textures are downloaded and the routing data, camera path and 44-second timing are unchanged. When the operating system requests reduced motion, the opening frame stays still until Play is pressed, including after Replay resets it.
